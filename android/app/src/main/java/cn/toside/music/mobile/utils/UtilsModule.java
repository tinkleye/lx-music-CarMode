package cn.toside.music.mobile.utils;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Rect;
import android.net.Uri;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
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

public class UtilsModule extends ReactContextBaseJavaModule {
  private final ReactApplicationContext reactContext;

  private int listenerCount = 0;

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
        utilsEvent.sendEvent(utilsEvent.VOICE_INTENT, params);
      }
    };
    reactContext.registerReceiver(voiceReceiver, filter);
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
      Intent installApp = new Intent(Intent.ACTION_INSTALL_PACKAGE);
      installApp.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
      installApp.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      installApp.setData(contentUri);
      installApp.putExtra(Intent.EXTRA_INSTALLER_PACKAGE_NAME, reactContext.getApplicationInfo().packageName);
      reactContext.startActivity(installApp);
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
   * 【v83】一键授权：内嵌 adb 客户端连接本机 adbd(127.0.0.1:5555) 自动执行
   * pm grant READ_LOGS（生态标准做法，瑞虎/瑶光记录仪同款，仅此一条命令）。
   * 返回 {ok, stage, detail}：
   *   ok=true 全部成功；stage=connect 连不上（引导 adb tcpip 5555 一次）；
   *   stage=auth 等待车机屏幕点「允许 USB 调试」；stage=cmd 命令执行失败。
   */
  @ReactMethod
  public void grantReadLogsViaAdb(final Promise promise) {
    new Thread(() -> {
      AdbGrantHelper.Result r = new AdbGrantHelper().grantReadLogs(reactContext);
      WritableMap map = Arguments.createMap();
      map.putBoolean("ok", r.ok);
      map.putString("stage", r.stage);
      map.putString("detail", r.detail);
      promise.resolve(map);
    }).start();
  }

  /**
   * 【v83】一键授权通道执行任意 shell 命令（复用已配对密钥）。
   * 用于端到端测试：log -t LXVoiceTest '...' 写测试行，验证监听链路。
   */
  @ReactMethod
  public void adbShell(final String cmd, final Promise promise) {
    new Thread(() -> {
      AdbGrantHelper.Result r = new AdbGrantHelper().runShell(reactContext, cmd);
      WritableMap map = Arguments.createMap();
      map.putBoolean("ok", r.ok);
      map.putString("stage", r.stage);
      map.putString("detail", r.detail);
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
}

