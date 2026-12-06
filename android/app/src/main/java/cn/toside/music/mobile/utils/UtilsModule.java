package cn.toside.music.mobile.utils;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.net.Uri;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.app.LocaleManagerCompat;
import androidx.core.content.FileProvider;
import androidx.core.os.LocaleListCompat;

import cn.toside.music.mobile.MainActivity;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.bridge.WritableNativeArray;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.util.Locale;
import java.util.Objects;

import org.json.JSONArray;
import org.json.JSONObject;

public class UtilsModule extends ReactContextBaseJavaModule {
  private final ReactApplicationContext reactContext;

  private int listenerCount = 0;

  /** 【v95】持有语音广播接收器引用，供 JS 看门狗在"服务在发、界面收不到"时重挂一次 */
  private BroadcastReceiver voiceReceiver;

  UtilsEvent utilsEvent;

  UtilsModule(ReactApplicationContext reactContext) {
    super(reactContext);
    this.reactContext = reactContext;
    utilsEvent = new UtilsEvent(reactContext);
    registerScreenBroadcastReceiver();
    registerVoiceIntentReceiver();
  }

  @Override
  public String getName() {
    return "UtilsModule";
  }

  @ReactMethod
  public void addListener(String eventName) {
    if (listenerCount == 0) {
      // Set up any upstream listeners or background tasks as necessary
    }

    listenerCount += 1;
  }

  @ReactMethod
  public void removeListeners(Integer count) {
    listenerCount -= count;
    if (listenerCount == 0) {
      // Remove upstream listeners, stop unnecessary background tasks
    }
  }

  private void registerScreenBroadcastReceiver() {
    final IntentFilter theFilter = new IntentFilter();
    /** System Defined Broadcast */
    theFilter.addAction(Intent.ACTION_SCREEN_ON);
    theFilter.addAction(Intent.ACTION_SCREEN_OFF);

    BroadcastReceiver screenOnOffReceiver = new BroadcastReceiver() {
      @Override
      public void onReceive(Context context, Intent intent) {
        String strAction = intent.getAction();

        WritableMap params = Arguments.createMap();

        switch (Objects.requireNonNull(strAction)) {
          case Intent.ACTION_SCREEN_OFF:

            params.putString("state", "OFF");
            utilsEvent.sendEvent(utilsEvent.SCREEN_STATE, params);
            break;
          case Intent.ACTION_SCREEN_ON:
            params.putString("state", "ON");
            utilsEvent.sendEvent(utilsEvent.SCREEN_STATE, params);
            break;
        }
      }
    };

    reactContext.registerReceiver(screenOnOffReceiver, theFilter);
  }

  /**
   * 【v72】接收 VoiceIntentService 的应用内广播，转发给 JS（voice-intent 事件）。
   */
  private void registerVoiceIntentReceiver() {
    IntentFilter filter = new IntentFilter(VoiceIntentService.ACTION_INTENT);
    BroadcastReceiver voiceReceiver = new BroadcastReceiver() {
      @Override
      public void onReceive(Context context, Intent intent) {
        WritableMap params = Arguments.createMap();
        params.putString("type", intent.getStringExtra("type"));
        params.putString("text", intent.getStringExtra("text"));
        params.putString("intent", intent.getStringExtra("intent"));
        // 【v98】必须把原生单调序号带回 JS：队列补发靠它判断"这条是不是已经执行过"。
        // v96 漏了这一行，导致 JS 的 lastSeq 永远停在初值，watchdog 每次 drain
        // 都把 120 秒内已执行过的指令整批重放一遍——表现为"说一次下一首切两首"。
        long seq = intent.getLongExtra("seq", 0);
        if (seq > 0) params.putDouble("seq", (double) seq);
        try {
          utilsEvent.sendEvent(utilsEvent.VOICE_INTENT, params);
        } catch (Exception e) {
          // 【v95】React 实例已销毁时 emit 会抛异常，不能让它炸掉广播接收器
          Log.w("Utils", "voice intent emit failed", e);
        }
      }
    };
    this.voiceReceiver = voiceReceiver;
    try {
      reactContext.registerReceiver(voiceReceiver, filter);
    } catch (Exception e) {
      // 【v95】注册失败（context 已失效等）不再让构造流程崩掉；JS 看门狗会再调一次
      Log.w("Utils", "registerVoiceIntentReceiver failed", e);
    }
  }

  /**
   * 【v95】重挂语音广播接收器：服务在被系统重建、React 实例变化后可能出现
   * "服务在发广播但没有接收者"的半死状态。JS 看门狗比对"原生已转发条数"与
   * "界面已收到条数"，明显不匹配时调用本方法重挂一次。
   */
  @ReactMethod
  public void ensureVoiceIntentReceiver(Promise promise) {
    try {
      BroadcastReceiver old = this.voiceReceiver;
      if (old != null) {
        try {
          reactContext.unregisterReceiver(old);
        } catch (Exception ignore) {}
        this.voiceReceiver = null;
      }
      registerVoiceIntentReceiver();
      promise.resolve(this.voiceReceiver != null);
    } catch (Exception e) {
      promise.reject("Utils", "ensureVoiceIntentReceiver failed", e);
    }
  }

  /**
   * 【改造】开/关沉浸式全屏，供 JS 设置项「启动即全屏」调用。
   */
  @ReactMethod
  public void setFullscreen(boolean enable) {
    MainActivity.setFullscreenEnabled(enable);
  }

  @ReactMethod
  public void exitApp() {
    // https://github.com/wumke/react-native-exit-app/blob/master/android/src/main/java/com/github/wumke/RNExitApp/RNExitAppModule.java
    // android.os.Process.killProcess(android.os.Process.myPid());

    // https://stackoverflow.com/questions/6330200/how-to-quit-android-application-programmatically
    Activity currentActivity = reactContext.getCurrentActivity();
    Log.d("Utils", "Exit app...");
    if (currentActivity == null) {
      Log.d("Utils", "killProcess");
      android.os.Process.killProcess(android.os.Process.myPid());
    } else {
      currentActivity.finishAndRemoveTask();
      System.exit(0);
    }
  }

  @ReactMethod
  public void getSupportedAbis(Promise promise) {
    // https://github.com/react-native-device-info/react-native-device-info/blob/ff8f672cb08fa39a887567d6e23e2f08778e8340/android/src/main/java/com/learnium/RNDeviceInfo/RNDeviceModule.java#L877
    WritableArray array = new WritableNativeArray();
    for (String abi : Build.SUPPORTED_ABIS) {
      array.pushString(abi);
    }
    promise.resolve(array);
  }

  /**
   * 【v97】读取 APK 包内声明的 versionCode / versionName / packageName。
   *
   * 用途：在线更新下载完成后，用它在交给系统安装器之前验证"下到的到底是不是这个版本"。
   * 背景：v96 出现过"提示 105、下载完却装成 104 并被判同版本"，而当时所有校验只查
   * HTTP 200 + 写入字节数，非 APK 内容或旧包都能蒙混过关，事后无法自证。
   *
   * 注意：返回的是**打包后真实写入 manifest 的 versionCode**（本工程按 abi 放大过 1000 倍，
   * 例如 105003），不是 package.json 里的基础值。
   */
  @ReactMethod
  public void getApkVersionCode(String filePath, Promise promise) {
    try {
      if (!new File(filePath).exists()) {
        promise.resolve(null);
        return;
      }
      PackageManager pm = getReactApplicationContext().getPackageManager();
      PackageInfo info = pm.getPackageArchiveInfo(filePath, 0);
      if (info == null) {
        // 文件存在但解析不出包信息 = 内容不是合法 APK
        promise.resolve(null);
        return;
      }
      long code;
      if (Build.VERSION.SDK_INT >= 28) {
        code = info.getLongVersionCode();
      } else {
        code = info.versionCode;
      }
      WritableMap map = Arguments.createMap();
      map.putDouble("versionCode", (double) code);
      map.putString("versionName", info.versionName == null ? "" : info.versionName);
      map.putString("packageName", info.packageName == null ? "" : info.packageName);
      promise.resolve(map);
    } catch (Exception e) {
      promise.reject("Utils", "getApkVersionCode failed: " + e.getMessage(), e);
    }
  }

  @ReactMethod
  public void installApk(String filePath, String fileProviderAuthority, Promise promise) {
    // https://github.com/mikehardy/react-native-update-apk/blob/master/android/src/main/java/net/mikehardy/rnupdateapk/RNUpdateAPK.java
    File file = new File(filePath);
    if (!file.exists()) {
      Log.e("Utils", "installApk: file doe snot exist '" + filePath + "'");
      // FIXME this should take a promise and fail it
      promise.reject("Utils", "installApk: file doe snot exist '" + filePath + "'");
      return;
    }

    if (Build.VERSION.SDK_INT >= 24) {
      // API24 and up has a package installer that can handle FileProvider content:// URIs
      Uri contentUri;
      try {
        contentUri = FileProvider.getUriForFile(getReactApplicationContext(), fileProviderAuthority, file);
      } catch (Exception e) {
        // FIXME should be a Promise.reject really
        Log.e("Utils", "installApk exception with authority name '" + fileProviderAuthority + "'", e);
        promise.reject("Utils", "installApk exception with authority name '" + fileProviderAuthority + "'");
        return;
        // throw e;
      }
      // 【v111】装包 intent 改用「文件管理器/GitHub 上绝大多数应用」的标准写法：
      // ACTION_VIEW + application/vnd.android.package-archive。
      // 上游继承下来的 ACTION_INSTALL_PACKAGE 是 API 29 起已废弃的老动作、且不带 MIME type，
      // 手机厂商的安装器两条都实现所以上游在手机上没事；车机 ROM 的安装器只把
      // ACTION_VIEW + MIME 这条做全，老动作落到兜底分支就会报出不合逻辑的「已安装更高版本」。
      // 同时删掉 EXTRA_INSTALLER_PACKAGE_NAME（本工程特有，标准写法里没有）。
      Intent installApp = new Intent(Intent.ACTION_VIEW);
      installApp.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
      installApp.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      installApp.setDataAndType(contentUri, "application/vnd.android.package-archive");
      // 【v109】上游这里裸调 startActivity：没有安装器/被 ROM 禁用的车机上会抛
      // ActivityNotFoundException，promise 永不 settle，JS 侧状态卡在 downloading、按钮永久禁用。
      // 现在包一层，失败就 reject，让用户看到"更新失败"而不是界面卡死。
      try {
        reactContext.startActivity(installApp);
      } catch (Exception e) {
        Log.e("Utils", "installApk: startActivity failed", e);
        promise.reject("Utils", "installApk: startActivity failed", e);
        return;
      }
      promise.resolve(null);
    } else {
      // Old APIs do not handle content:// URIs, so use an old file:// style
      String cmd = "chmod 777 " + file;
      try {
        Runtime.getRuntime().exec(cmd);
      } catch (Exception e) {
        // e.printStackTrace();
        Log.e("Utils", "installApk exception : " + e.getMessage(), e);
        promise.reject("Utils", e.getMessage());
      }
      Intent intent = new Intent(Intent.ACTION_VIEW);
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      intent.setDataAndType(Uri.parse("file://" + file), "application/vnd.android.package-archive");
      reactContext.startActivity(intent);
      promise.resolve(null);
    }
  }

  @ReactMethod
  public void screenkeepAwake() {
    // https://github.com/corbt/react-native-keep-awake/blob/master/android/src/main/java/com/corbt/keepawake/KCKeepAwake.java
    final Activity activity = getCurrentActivity();

    if (activity != null) {
      activity.runOnUiThread(() -> {
        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
      });
    }
  }

  @ReactMethod
  public void screenUnkeepAwake() {
    // https://github.com/corbt/react-native-keep-awake/blob/master/android/src/main/java/com/corbt/keepawake/KCKeepAwake.java
    final Activity activity = getCurrentActivity();

    if (activity != null) {
      activity.runOnUiThread(() -> {
        activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
      });
    }
  }

  /**
   Gets the device's WiFi interface IP address
   @return device's WiFi IP if connected to WiFi, else '0.0.0.0'
   */
  @ReactMethod
  public void getWIFIIPV4Address(final Promise promise) throws Exception {
    // https://github.com/pusherman/react-native-network-info/blob/master/android/src/main/java/com/pusherman/networkinfo/RNNetworkInfo.java
    WifiManager wifi = (WifiManager) reactContext.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
    new Thread(new Runnable() {
      public void run() {
        try {
          WifiInfo info = wifi.getConnectionInfo();
          int ipAddress = info.getIpAddress();
          @SuppressLint("DefaultLocale") String stringip = String.format("%d.%d.%d.%d", (ipAddress & 0xff), (ipAddress >> 8 & 0xff),
            (ipAddress >> 16 & 0xff), (ipAddress >> 24 & 0xff));
          promise.resolve(stringip);
        }catch (Exception e) {
          promise.resolve(null);
        }
      }
    }).start();
  }

  // https://stackoverflow.com/a/26117646
  @ReactMethod
  public void getDeviceName(final Promise promise) {
    String manufacturer = Build.MANUFACTURER;
    String model = Build.MODEL;
    if (model.startsWith(manufacturer)) {
      promise.resolve(capitalize(model));
    } else {
      promise.resolve(capitalize(manufacturer) + " " + model);
    }
  }
  private String capitalize(String s) {
    if (s == null || s.isEmpty()) {
      return "";
    }
    char first = s.charAt(0);
    if (Character.isUpperCase(first)) {
      return s;
    } else {
      return Character.toUpperCase(first) + s.substring(1);
    }
  }

  @ReactMethod
  public void isNotificationsEnabled(final Promise promise) {
    new Thread(() -> {
      boolean enabled = NotificationPermissionUtil.isNotificationsEnabled(
        reactContext.getApplicationContext());
      promise.resolve(enabled);
    }).start();
  }

  @ReactMethod
  public void openNotificationPermissionActivity(Promise promise) {
    new Thread(() -> {
      boolean result = NotificationPermissionUtil.openNotificationPermissionActivity(
        reactContext.getApplicationContext());
      promise.resolve(result);
    }).start();
  }

  /**
   * 【v63】是否已授予「所有文件访问」权限（Android 11+ 写公共目录/U 盘需要）。
   * Android 10 及以下视为已授权（无 scoped storage 强制）。
   */
  @ReactMethod
  public void isAllFilesAccessGranted(final Promise promise) {
    boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.R
      || Environment.isExternalStorageManager();
    promise.resolve(granted);
  }

  /**
   * 【v63】跳转系统设置，引导用户授予「所有文件访问」权限。
   * 【v64】部分车机 ROM 不响应「本应用专属」授权 action（点了不弹窗），
   * 先探测是否有可用 Activity，没有就兜底跳「所有文件访问权限」应用列表页。
   */
  @ReactMethod
  public void requestAllFilesAccess(final Promise promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      promise.resolve(true);
      return;
    }
    // 优先：直接打开本应用专属授权页
    try {
      Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
      intent.setData(Uri.parse("package:" + reactContext.getPackageName()));
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      if (intent.resolveActivity(reactContext.getPackageManager()) != null) {
        reactContext.startActivity(intent);
        promise.resolve(true);
        return;
      }
    } catch (Exception e) {
      Log.w("Utils", "requestAllFilesAccess(app-specific) failed", e);
    }
    // 兜底 1：跳系统「所有文件访问权限」应用列表页，让用户手动找到本应用打开
    try {
      Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      if (intent.resolveActivity(reactContext.getPackageManager()) != null) {
        reactContext.startActivity(intent);
        promise.resolve(true);
        return;
      }
    } catch (Exception e) {
      Log.w("Utils", "requestAllFilesAccess(list) failed", e);
    }
    // 兜底 2：跳本应用详情页（几乎必有），用户在里面找「所有文件访问」开关
    try {
      Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
      intent.setData(Uri.parse("package:" + reactContext.getPackageName()));
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      reactContext.startActivity(intent);
      promise.resolve(true);
    } catch (Exception e) {
      Log.w("Utils", "requestAllFilesAccess(app-details) failed", e);
      promise.resolve(false);
    }
  }

  @ReactMethod
  public void shareText(String shareTitle, String title, String text) {
    Intent shareIntent = new Intent(Intent.ACTION_SEND);
    shareIntent.setType("text/plain");
    shareIntent.putExtra(Intent.EXTRA_TEXT,text);
    shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);
    Objects.requireNonNull(reactContext.getCurrentActivity()).startActivity(Intent.createChooser(shareIntent, shareTitle));
  }

  // https://stackoverflow.com/questions/73463341/in-per-app-language-how-to-get-app-locale-in-api-33-if-system-locale-is-diffe
  @ReactMethod
  public void getSystemLocales(Promise promise) {
    Locale locale = null;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      LocaleListCompat list = LocaleManagerCompat.getSystemLocales(reactContext);
      if (!list.isEmpty()) {
        locale = list.get(0);
      } else {
        promise.resolve(null);
        return;
      }
    } else {
      locale = Locale.getDefault();
    }
    if (locale == null) {
      promise.resolve("");
      return;
    }

    // 格式化成 zh_cn、en_us 等
    String language = locale.getLanguage(); // zh, en
    String country = locale.getCountry();   // CN, US
    String localeStr;

    if (!country.isEmpty()) {
      localeStr = language.toLowerCase() + "_" + country.toLowerCase();
    } else {
      localeStr = language.toLowerCase();
    }

    promise.resolve(localeStr);
  }

  // https://github.com/Anthonyzou/react-native-full-screen/blob/master/android/src/main/java/com/rn/full/screen/FullScreen.java
  //  @ReactMethod
  //  public void onFullScreen() {
  //    UiThreadUtil.runOnUiThread(() -> {
  //      Activity currentActivity = reactContext.getCurrentActivity();
  //      if (currentActivity == null) return;
  //      currentActivity.getWindow().getDecorView().setSystemUiVisibility(
  //        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
  //          | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
  //          | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
  //          | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION // hide nav bar
  //          | View.SYSTEM_UI_FLAG_FULLSCREEN // hide status bar
  //          | View.SYSTEM_UI_FLAG_IMMERSIVE
  //      );
  //    });
  //  }
  //  @ReactMethod
  //  public void offFullScreen() {
  //    UiThreadUtil.runOnUiThread(() -> {
  //      Activity currentActivity = reactContext.getCurrentActivity();
  //      if (currentActivity == null) return;
  //      currentActivity.getWindow().getDecorView().setSystemUiVisibility(
  //        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
  //          | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
  //          | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
  //      );
  //    });
  //  }

  @ReactMethod
  public void getWindowSize(Promise promise) {
    WritableMap params = Arguments.createMap();

    Activity currentActivity = reactContext.getCurrentActivity();
    if (currentActivity == null) {
      params.putInt("width", 0);
      params.putInt("height", 0);
      promise.resolve(params);
      return;
    }
    // 获取当前应用可用区域大小
    Window window = currentActivity.getWindow();
    Rect rect = new Rect();
    window.getDecorView().getWindowVisibleDisplayFrame(rect);
    // View decorView = window.getDecorView();
    // int width = decorView.getMeasuredWidth();
    // int height = decorView.getMeasuredHeight();
    params.putInt("width", rect.width());
    params.putInt("height", rect.height());
    promise.resolve(params);
  }

  @ReactMethod
  public void isIgnoringBatteryOptimization(Promise promise) {
    new Thread(() -> {
      boolean result = BatteryOptimizationUtil.isIgnoringBatteryOptimization(
        reactContext.getApplicationContext(),
        reactContext.getPackageName()
      );
      promise.resolve(result);
    }).start();
  }

  @ReactMethod
  public void requestIgnoreBatteryOptimization(Promise promise) {
    new Thread(() -> {
      try {
        boolean result = BatteryOptimizationUtil.requestIgnoreBatteryOptimization(
          reactContext.getApplicationContext(),
          reactContext.getPackageName()
        );
        promise.resolve(result);
      } catch (Exception e) {
        promise.reject("ERROR", e);
      }
    }).start();
  }

  /**
   * 【v82】READ_LOGS 的 AppOps 模式查询（app 内自检，不需要任何外部工具）。
   * READ_LOGS 的 op 编号与 checkOpNoThrow 均为隐藏 API，用反射调用，双兜底：
   * op 编号 = OP_READ_LOGS 常量 → strOpToOp("READ_LOGS")；均失败返回 -1（ROM 未注册该 op）。
   * 返回：-1=op 不存在/查询失败；0=MODE_ALLOWED；1=MODE_IGNORED；2=MODE_ERRORED；3=MODE_DEFAULT
   */
  private int getReadLogsAppopsMode() {
    try {
      android.app.AppOpsManager appOps =
        (android.app.AppOpsManager) reactContext.getSystemService(Context.APP_OPS_SERVICE);
      if (appOps == null) return -1;
      int op = -1;
      try {
        op = android.app.AppOpsManager.class.getField("OP_READ_LOGS").getInt(null);
      } catch (Exception ignore) {}
      if (op < 0) {
        try {
          Object r = android.app.AppOpsManager.class
            .getMethod("strOpToOp", String.class).invoke(null, "READ_LOGS");
          if (r instanceof Integer) op = (Integer) r;
        } catch (Exception ignore) {}
      }
      if (op < 0) return -1;
      // checkOpNoThrow 有 int/String 两个重载（均隐藏），依次尝试
      java.lang.reflect.Method check;
      try {
        check = android.app.AppOpsManager.class.getMethod(
          "checkOpNoThrow", int.class, int.class, String.class);
        Object mode = check.invoke(appOps, op, android.os.Process.myUid(), reactContext.getPackageName());
        return mode instanceof Integer ? (Integer) mode : -1;
      } catch (NoSuchMethodException ignore) {
        check = android.app.AppOpsManager.class.getMethod(
          "checkOpNoThrow", String.class, int.class, String.class);
        Object mode = check.invoke(appOps, "READ_LOGS", android.os.Process.myUid(), reactContext.getPackageName());
        return mode instanceof Integer ? (Integer) mode : -1;
      }
    } catch (Exception e) {
      Log.w("Utils", "getReadLogsAppopsMode failed", e);
      return -1;
    }
  }

  /**
   * 【v82】logcat 试读：返回最近 200 行里「其他进程」的日志行数。
   * 无授权时 logd 只回显本 app 自身日志 → 结果 0；返回 -1 = 读取本身失败。
   */
  private int countOtherProcessLogLines() {
    BufferedReader reader = null;
    Process p = null;
    int count = 0;
    try {
      int myPid = android.os.Process.myPid();
      p = Runtime.getRuntime().exec(
        new String[]{"logcat", "-d", "-v", "threadtime", "-t", "200"});
      reader = new BufferedReader(new InputStreamReader(p.getInputStream()));
      String line;
      while ((line = reader.readLine()) != null) {
        if (line.startsWith("---------")) continue; // 各 buffer 头部行
        String[] fields = line.trim().split("\\s+");
        // threadtime 格式: date time pid tid level tag...
        if (fields.length < 5) continue;
        int pid;
        try {
          pid = Integer.parseInt(fields[2]);
        } catch (NumberFormatException e) {
          continue;
        }
        if (pid == myPid) continue; // 本 app 自身日志
        count++;
      }
      p.waitFor();
      return count;
    } catch (Exception e) {
      Log.w("Utils", "countOtherProcessLogLines failed", e);
      return -1;
    } finally {
      try { if (reader != null) reader.close(); } catch (Exception ignore) {}
      if (p != null) p.destroy();
    }
  }

  /**
   * 【v72】检测 READ_LOGS 是否已授权（READ_LOGS 为 appop 类权限，需 adb 等工具授权）。
   * 【v79】强校验：threadtime 解析 pid 列，只有出现「其他进程」的真实日志行才算读过。
   * 【v82】判定放宽：AppOps 查询返回 MODE_ALLOWED 也算通过（logd 的门禁就是它）——
   * 部分车机 ROM 授权已生效但试读恰好未见其他进程行时不再误判。
   */
  @ReactMethod
  public void isVoiceLogReadable(final Promise promise) {
    new Thread(() -> {
      int appopsMode = getReadLogsAppopsMode();
      if (appopsMode == android.app.AppOpsManager.MODE_ALLOWED) {
        promise.resolve(true);
        return;
      }
      promise.resolve(countOtherProcessLogLines() > 0);
    }).start();
  }

  /**
   * 【v82】语音授权三层自检（全部 app 内完成，弹窗展示定位断点，替代盲试 adb 命令）：
   * - perm:   pm grant 层（PackageManager 授权状态）1=已授予 0=未授予
   * - appops: AppOps 层模式（logd 真正的门禁）-1=op 不存在/查询失败 0=allow 1=ignore 2=errored 3=default
   * - lines:  实读层（logcat 试读其他进程行数）-1=读取失败
   */
  @ReactMethod
  public void getVoiceAuthDiag(final Promise promise) {
    new Thread(() -> {
      WritableMap map = Arguments.createMap();
      int perm;
      if (Build.VERSION.SDK_INT >= 23) {
        perm = reactContext.checkSelfPermission("android.permission.READ_LOGS");
      } else {
        @SuppressLint("WrongConstant")
        int p = reactContext.checkCallingOrSelfPermission("android.permission.READ_LOGS");
        perm = p;
      }
      map.putInt("perm", perm == android.content.pm.PackageManager.PERMISSION_GRANTED ? 1 : 0);
      map.putInt("appops", getReadLogsAppopsMode());
      map.putInt("lines", countOtherProcessLogLines());
      promise.resolve(map);
    }).start();
  }

  /**
   * 【v72】启/停星途语音搜歌前台服务。
   */
  @ReactMethod
  public void setVoiceIntentService(boolean enable, Promise promise) {
    try {
      Intent intent = new Intent(reactContext, VoiceIntentService.class);
      if (enable) {
        if (Build.VERSION.SDK_INT >= 26) reactContext.startForegroundService(intent);
        else reactContext.startService(intent);
      } else {
        reactContext.stopService(intent);
      }
      promise.resolve(true);
    } catch (Exception e) {
      promise.reject("Utils", "setVoiceIntentService failed", e);
    }
  }

  /**
   * 【v109】拉起本应用（语音指令「打开车载音乐」）。
   *
   * 与 restartApp 的区别：不动任务栈、不杀进程。车机语音场景下用户往往只是把
   * 导航切回前台，播放要继续——所以这里只能 NEW_TASK 把已有任务带上来。
   */
  @ReactMethod
  public void launchSelf(Promise promise) {
    try {
      Intent intent = buildLaunchIntent();
      if (intent == null) {
        promise.reject("Utils", "launchSelf: no launch intent");
        return;
      }
      // 只 NEW_TASK：任务已在时系统直接把现有任务带到前台，页面与播放都不变
      reactContext.startActivity(intent);
      promise.resolve(true);
    } catch (Exception e) {
      promise.reject("Utils", "launchSelf failed", e);
    }
  }

  /** 本应用的启动 Intent（NEW_TASK）；拿不到返回 null */
  private Intent buildLaunchIntent() {
    Intent intent = reactContext.getPackageManager().getLaunchIntentForPackage(reactContext.getPackageName());
    if (intent != null) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    return intent;
  }

  /**
   * 【v99】重启应用：READ_LOGS 经 pm grant 写入后必须重建进程才生效（实车实测），
   * 授权弹窗里给用户一键重启，省掉"从最近任务划掉再点图标"。
   *
   * 实现用 AlarmManager 预定 200ms 后拉起自身，再结束当前进程：
   * 不能 startActivity 后立刻 killProcess——新 Activity 还在同一进程里，会被连坐杀掉。
   */
  @ReactMethod
  public void restartApp(Promise promise) {
    try {
      Intent intent = buildLaunchIntent();
      if (intent == null) {
        promise.reject("Utils", "restartApp: no launch intent");
        return;
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK);
      int flags = PendingIntent.FLAG_UPDATE_CURRENT;
      if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
      PendingIntent pending = PendingIntent.getActivity(reactContext, 20261206, intent, flags);
      AlarmManager am = (AlarmManager) reactContext.getSystemService(Context.ALARM_SERVICE);
      if (am == null) {
        promise.reject("Utils", "restartApp: no AlarmManager");
        return;
      }
      am.set(AlarmManager.RTC, System.currentTimeMillis() + 200, pending);
      promise.resolve(true);
      new Handler(Looper.getMainLooper()).postDelayed(() -> {
        // 全限定名：本文件另有用 Runtime.exec 得到的 java.lang.Process，import android.os.Process 会把它顶掉
        android.os.Process.killProcess(android.os.Process.myPid());
        System.exit(0);
      }, 120);
    } catch (Exception e) {
      promise.reject("Utils", "restartApp failed", e);
    }
  }

  /**
   * 【v96】拉取队列里 seq > lastSeq 的语音指令——广播之外的第二条投递路径。
   *
   * 为什么需要：广播是"发出去就不管"，服务先于 RN 起来（开机自启）或接收器
   * 短暂失效时，指令会永久消失。队列最多留 32 条 / 120s，JS 挂载或回前台时
   * 按 seq 拉一次，把漏掉的补回来。seq 单调，天然幂等。
   */
  @ReactMethod
  public void consumeVoiceIntents(double lastSeq, Promise promise) {
    try {
      JSONObject raw = VoiceIntentService.drainSince((long) lastSeq);
      WritableMap map = Arguments.createMap();
      map.putDouble("seq", raw.optLong("seq"));
      WritableArray events = Arguments.createArray();
      JSONArray arr = raw.optJSONArray("events");
      if (arr != null) {
        for (int i = 0; i < arr.length(); i++) {
          JSONObject e = arr.getJSONObject(i);
          WritableMap em = Arguments.createMap();
          em.putDouble("seq", e.optLong("seq"));
          em.putString("type", e.optString("type"));
          em.putString("text", e.optString("text"));
          if (e.has("intent")) em.putString("intent", e.optString("intent"));
          em.putDouble("ts", e.optLong("ts"));
          events.pushMap(em);
        }
      }
      map.putArray("events", events);
      promise.resolve(map);
    } catch (Exception e) {
      promise.reject("Utils", "consumeVoiceIntents failed", e);
    }
  }

  /**
   * 【v96】切换 logcat buffer：false=main,system（默认，去掉极吵的 events），
   * true=all（兼容开关，某条 tag 不在 main/system 时用）。
   * 切换后立即重建读流（restartReader），并落盘供冷启保持。
   */
  @ReactMethod
  public void setVoicePipeMode(boolean all, Promise promise) {
    try {
      SharedPreferences sp = reactContext.getSharedPreferences(VoiceIntentService.PREFS, Context.MODE_PRIVATE);
      sp.edit().putBoolean(VoiceIntentService.KEY_PIPE_ALL, all).apply();
      VoiceIntentService.applyPipeMode(all);
      promise.resolve(true);
    } catch (Exception e) {
      promise.reject("Utils", "setVoicePipeMode failed", e);
    }
  }

  /**
   * 【v96】写入"语音功能已开启"标记，供开机自启判断是否拉起服务。
   * 默认 false：没开过语音的机器不该被前台服务常驻。JS 在开关变化时调用。
   */
  @ReactMethod
  public void setVoiceEnabledFlag(boolean enabled, Promise promise) {
    try {
      SharedPreferences sp = reactContext.getSharedPreferences(VoiceIntentService.PREFS, Context.MODE_PRIVATE);
      sp.edit().putBoolean(VoiceIntentService.KEY_ENABLED, enabled).apply();
      promise.resolve(true);
    } catch (Exception e) {
      promise.reject("Utils", "setVoiceEnabledFlag failed", e);
    }
  }

  /** 距今毫秒数；从未发生过返回 -1（JS 侧显示"无记录"） */
  private double agoMs(long ts) {
    if (ts <= 0) return -1;
    return (double) (System.currentTimeMillis() - ts);
  }

  /**
   * 【v95】语音运行时诊断：服务存活 / 读线程状态 / 重连与停滞次数 / 读行数 /
   * 命中与转发次数 / 最近命中与转发时间 / 最近 10 条命中原文。
   * 设置页「语音诊断」直接消费，替代"导 logcat 才能定位"。
   */
  @ReactMethod
  public void getVoiceDiag(Promise promise) {
    try {
      WritableMap map = Arguments.createMap();
      map.putBoolean("running", VoiceIntentService.Diag.serviceRunning);
      map.putBoolean("readerAlive", VoiceIntentService.Diag.readerAlive);
      map.putBoolean("receiverRegistered", voiceReceiver != null);
      map.putInt("reconnects", VoiceIntentService.Diag.reconnectCount);
      map.putInt("stalls", VoiceIntentService.Diag.stallRestarts);
      map.putDouble("serviceUpAgo", agoMs(VoiceIntentService.Diag.serviceStartMs));
      map.putDouble("lastLineAgo", agoMs(VoiceIntentService.Diag.lastLineMs));
      map.putDouble("lastHitAgo", agoMs(VoiceIntentService.Diag.lastHitMs));
      map.putDouble("lastForwardAgo", agoMs(VoiceIntentService.Diag.lastForwardMs));
      map.putDouble("streamUpAgo", agoMs(VoiceIntentService.Diag.lastStreamStartMs));
      map.putInt("lines", (int) Math.min(VoiceIntentService.Diag.lineCount, Integer.MAX_VALUE));
      map.putInt("hits", (int) Math.min(VoiceIntentService.Diag.hitCount, Integer.MAX_VALUE));
      map.putInt("forwards", (int) Math.min(VoiceIntentService.Diag.forwardCount, Integer.MAX_VALUE));
      map.putString("lastHitType", VoiceIntentService.Diag.lastHitType);
      map.putString("lastHitText", VoiceIntentService.Diag.lastHitText);
      map.putString("lastRawLine", VoiceIntentService.Diag.lastRawLine);
      // 【v96】分通道计数 + 队列 + buffer 模式 + 拼写 + 开机自检
      map.putDouble("lastVoiceLineAgo", agoMs(VoiceIntentService.Diag.lastVoiceLineMs));
      map.putInt("cSr20055", VoiceIntentService.Diag.cSr20055);
      map.putInt("cSr20051", VoiceIntentService.Diag.cSr20051);
      map.putInt("cMvw", VoiceIntentService.Diag.cMvw);
      map.putInt("cGkai", VoiceIntentService.Diag.cGkai);
      map.putInt("cSrtext", VoiceIntentService.Diag.cSrtext);
      map.putInt("pending", VoiceIntentService.pendingCount());
      map.putString("pipeMode", VoiceIntentService.Diag.pipeMode);
      map.putString("keywordSpelling", VoiceIntentService.Diag.keywordSpelling);
      map.putDouble("bootReceivedAgo", agoMs(VoiceIntentService.Diag.bootReceivedMs));
      WritableArray recent = Arguments.createArray();
      for (String entry : VoiceIntentService.Diag.recentEntries()) recent.pushString(entry);
      map.putArray("recent", recent);
      promise.resolve(map);
    } catch (Exception e) {
      promise.reject("Utils", "getVoiceDiag failed", e);
    }
  }

  /**
   * 【v95】一次性探测车机语音引擎最近有没有输出识别帧：
   * 直接 dump 最近若干条 SrSolution / EMvwSession 日志（不跟随），
   * 统计总数、20055/20051 帧数、免唤醒关键词行数，并回传最后一行原文。
   *
   * 用途：用户说了一句但没反应时点一下——
   * - total=0 → 车机引擎这段时间根本没输出（与我们无关，需要换读取通道或引擎侧问题）；
   * - total>0 但 frames=0 → 引擎在输出，但帧格式/字段变了；
   * - frames>0 → 引擎正常，断点在服务/广播/JS，配合服务状态继续定位。
   */
  @ReactMethod
  public void probeVoiceLogs(Promise promise) {
    new Thread(() -> {
      BufferedReader reader = null;
      Process p = null;
      try {
        // 【v95】只看最近 10 分钟：logcat 的 "-t <时间串>" 是"从该时刻起到现在"，
        // 语义确定（对比 "-t <条数>" 是先截原始行再过滤，车机日志吵时会一条不剩）。
        String since = null;
        try {
          since = new java.text.SimpleDateFormat("MM-dd HH:mm:ss.SSS", java.util.Locale.US)
            .format(new java.util.Date(System.currentTimeMillis() - 10 * 60 * 1000));
        } catch (Exception ignore) {}
        String[] tags = {"SrSolution:V", "EMvwSession:V", "EMvwSessionLEFT:V", "SrEngine:V", "*:S"};
        java.util.ArrayList<String> cmd = new java.util.ArrayList<>();
        java.util.Collections.addAll(cmd, "logcat", "-d", "-v", "brief", "-b", "all");
        if (since != null) {
          cmd.add("-t");
          cmd.add(since);
        }
        java.util.Collections.addAll(cmd, tags);
        p = Runtime.getRuntime().exec(cmd.toArray(new String[0]));
        reader = new BufferedReader(new InputStreamReader(p.getInputStream()));
        String line;
        int total = 0, frames = 0, mvw = 0;
        String last = "";
        long deadline = System.currentTimeMillis() + 2000;
        while ((line = reader.readLine()) != null) {
          if (!line.startsWith("---------")) {
            total++;
            if (line.contains("20055") || line.contains("20051")) frames++;
            if (line.contains("keywword")) mvw++;
            if (line.length() > 200) line = line.substring(0, 200);
            last = line;
          }
          if (System.currentTimeMillis() > deadline) break;
        }
        if (p != null) p.destroy();
        WritableMap map = Arguments.createMap();
        map.putInt("total", total);
        map.putInt("frames", frames);
        map.putInt("mvw", mvw);
        map.putString("lastLine", last);
        promise.resolve(map);
      } catch (Exception e) {
        promise.reject("Utils", "probeVoiceLogs failed", e);
      } finally {
        try { if (reader != null) reader.close(); } catch (Exception ignore) {}
        if (p != null) p.destroy();
      }
    }).start();
  }
}

