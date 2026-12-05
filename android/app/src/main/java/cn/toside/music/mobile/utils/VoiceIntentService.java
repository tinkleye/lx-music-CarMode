package cn.toside.music.mobile.utils;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * 【v72】星途语音搜歌：前台服务实时读 logcat，过滤讯飞 SrSolution tag 的
 * 20055（逐字识别帧）/ 20051（云端语义帧），解析出整句后以应用内广播发给
 * UtilsModule（持有 ReactContext）转发给 JS 处理。
 *
 * 仅在设置开关开启且已获 READ_LOGS 授权时启动；逐行读取即读即弃，
 * 内存只保留单行缓冲，常驻增量 < 10MB。
 */
public class VoiceIntentService extends Service {
  private static final String TAG = "VoiceIntent";
  // 【v94】这里刻意保留旧包名 "cn.toside.music.mobile.VOICE_INTENT"，不要跟着 applicationId 改。
  // 它是应用内部的广播标识：全仓只有此处定义 + 下方 sendIntent 发送，接收端也走 setPackage(getPackageName())
  // 限定在本应用内，与包名是否一致不影响功能。一旦只改这里而漏掉某个动态注册点，语音广播链会断。
  public static final String ACTION_INTENT = "cn.toside.music.mobile.VOICE_INTENT";
  private static final String CHANNEL_ID = "voice_intent_channel";
  private static final int NOTIFY_ID = 72;

  private Thread readerThread;
  private Process logcatProcess;

  /** 【v79】logcat 流断开后的重连退避序列（无授权时流会立即 EOF，授权补做后自动恢复） */
  private static final long[] RECONNECT_DELAYS_MS = {3000, 10000, 30000};

  @Nullable
  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  @Override
  public void onCreate() {
    super.onCreate();
    startForegroundWithNotify();
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    startReader();
    return START_STICKY;
  }

  private void startForegroundWithNotify() {
    NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    Notification notification;
    if (Build.VERSION.SDK_INT >= 26) {
      NotificationChannel channel = new NotificationChannel(CHANNEL_ID,
        "星途语音搜歌", NotificationManager.IMPORTANCE_LOW);
      channel.setShowBadge(false);
      nm.createNotificationChannel(channel);
      notification = new Notification.Builder(this, CHANNEL_ID)
        .setContentTitle("星途语音搜歌运行中")
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setOngoing(true)
        .build();
    } else {
      notification = new NotificationCompat.Builder(this)
        .setContentTitle("星途语音搜歌运行中")
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setOngoing(true)
        .build();
    }
    startForeground(NOTIFY_ID, notification);
  }

  /**
   * 【v79】读线程改为常驻循环：logcat 流意外结束（含无授权时立即 EOF、系统
   * 杀掉 logcat 子进程等）不再静默退出，按 3s→10s→30s 退避重连；读到过真实
   * 日志则重置退避。授权补做后无需重启 app 即可恢复（最多 30 秒）。
   */
  private synchronized void startReader() {
    if (readerThread != null && readerThread.isAlive()) return;
    readerThread = new Thread(() -> {
      int fails = 0;
      while (!Thread.currentThread().isInterrupted()) {
        boolean gotLine = false;
        try {
          // -T 1 从最新一行开始，不回放历史日志（避免启动瞬间旧日志误触发）
          // 【v83】加 LXVoiceTest tag：端到端测试指令（log -t LXVoiceTest）验证监听链路
          // 【v84】加 EMvwSessionLEFT tag：免唤醒关键词命中行（keywword: <词>）
          logcatProcess = Runtime.getRuntime().exec(
            new String[]{"logcat", "-T", "1", "-v", "brief", "SrSolution:D", "EMvwSessionLEFT:D", "LXVoiceTest:D", "*:S"});
          BufferedReader reader = new BufferedReader(
            new InputStreamReader(logcatProcess.getInputStream()), 8192);
          String line;
          while (!Thread.currentThread().isInterrupted() && (line = reader.readLine()) != null) {
            // 头部行不算真实日志：无授权时只有头部行，需保持退避节奏
            if (!line.startsWith("---------")) gotLine = true;
            handleLogLine(line);
          }
        } catch (Exception e) {
          Log.w(TAG, "logcat reader exited", e);
        } finally {
          if (logcatProcess != null) {
            logcatProcess.destroy();
            logcatProcess = null;
          }
        }
        if (Thread.currentThread().isInterrupted()) break;
        if (gotLine) fails = 0;
        long delay = RECONNECT_DELAYS_MS[Math.min(fails, RECONNECT_DELAYS_MS.length - 1)];
        fails++;
        Log.w(TAG, "logcat stream ended, reconnect in " + delay + "ms");
        try {
          Thread.sleep(delay);
        } catch (InterruptedException e) {
          break;
        }
      }
    });
    readerThread.setPriority(Thread.MIN_PRIORITY);
    readerThread.start();
  }

  private void handleLogLine(String line) {
    try {
      final String msg20055 = "onSRMsgProc_: 20055";
      int idx = line.indexOf(msg20055);
      if (idx >= 0) {
        handleSr20055(line.substring(idx + msg20055.length()).trim());
        return;
      }
      final String msg20051 = "onSRMsgProc_: 20051";
      idx = line.indexOf(msg20051);
      if (idx >= 0) {
        handleSr20051(line.substring(idx + msg20051.length()).trim());
        return;
      }
      // 【v84】免唤醒关键词命中行：I/EMvwSessionLEFT(pid): keywword: <词>。
      // 只转发词本身，白名单过滤在 JS 侧（唤醒词"你好星途"等会被丢弃）。
      idx = line.indexOf("EMvwSessionLEFT");
      if (idx >= 0) {
        final String keywordPrefix = "keywword: ";
        int kw = line.indexOf(keywordPrefix, idx);
        if (kw >= 0) {
          String word = line.substring(kw + keywordPrefix.length()).trim();
          if (!word.isEmpty()) sendIntent("mvw", word, null);
        }
        return;
      }
      // 【v83】端到端测试指令行：brief 格式 I/LXVoiceTest(pid): 内容，转发 JS 弹确认
      idx = line.indexOf("LXVoiceTest");
      if (idx >= 0 && line.indexOf(": ", idx) >= 0) {
        String content = line.substring(line.indexOf(": ", idx) + 2).trim();
        if (!content.isEmpty()) sendIntent("lxdiag", content, null);
      }
    } catch (Exception e) {
      // 单行解析失败直接忽略，不影响后续行
    }
  }

  /** 逐字识别帧：只处理 ls=true 的终帧，拼接出完整整句发给 JS */
  private void handleSr20055(String json) throws JSONException {
    JSONObject obj = new JSONObject(json);
    JSONObject text = obj.optJSONObject("text");
    if (text == null || !text.optBoolean("ls", false)) return;
    JSONArray ws = text.optJSONArray("ws");
    if (ws == null) return;
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < ws.length(); i++) {
      JSONArray cw = ws.getJSONObject(i).optJSONArray("cw");
      if (cw == null) continue;
      for (int j = 0; j < cw.length(); j++) {
        sb.append(cw.getJSONObject(j).optString("w", ""));
      }
    }
    String sentence = sb.toString().trim();
    if (sentence.isEmpty()) return;
    sendIntent("sr20055", sentence, null);
  }

  /** 云端语义帧：整包 intent JSON 发给 JS（槽位过滤/云端推荐结果由 JS 解析） */
  private void handleSr20051(String json) throws JSONException {
    JSONObject obj = new JSONObject(json);
    JSONObject intent = obj.optJSONObject("intent");
    if (intent == null) return;
    // 【v79】intent.text 是 TTS 播报文案（"请欣赏..."），用户原话在 normal_text；
    // 优先取原话，取不到再回退 text
    String text = intent.optString("normal_text", "");
    if (text.isEmpty()) text = intent.optString("text", "");
    if (text.isEmpty()) return;
    sendIntent("sr20051", text, intent.toString());
  }

  private void sendIntent(String type, String text, @Nullable String intentJson) {
    Intent intent = new Intent(ACTION_INTENT);
    intent.setPackage(getPackageName());
    intent.putExtra("type", type);
    intent.putExtra("text", text);
    if (intentJson != null) intent.putExtra("intent", intentJson);
    sendBroadcast(intent);
  }

  @Override
  public void onDestroy() {
    if (readerThread != null) readerThread.interrupt();
    if (logcatProcess != null) logcatProcess.destroy();
    super.onDestroy();
  }
}
