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
import java.util.ArrayDeque;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * 【v72】星途语音搜歌：前台服务实时读 logcat，过滤讯飞 SrSolution tag 的
 * 20055（逐字识别帧）/ 20051（云端语义帧），解析出整句后以应用内广播发给
 * UtilsModule（持有 ReactContext）转发给 JS 处理。
 *
 * 仅在设置开关开启且已获 READ_LOGS 授权时启动；逐行读取即读即弃，
 * 内存只保留单行缓冲，常驻增量 < 10MB。
 *
 * 【v95】补三件事（"语音用一会儿就失效"的根因治理）：
 * 1. 心跳 + 停滞自愈：服务自己每 60s 写一行 tag=VoiceHearbeat 的日志，读流会读到它。
 *    若 3 分钟连自己的心跳都收不到，说明 logcat 流已经卡死（不是"没人说话"），
 *    强制销毁子进程重建——修复"流静默停滞但 readLine 不返回 EOF"的死局。
 * 2. 运行时诊断快照（Diag，纯内存）：服务是否存活、读线程是否活着、重连/停滞次数、
 *    读过的行数、命中的指令、最近一次转发时间、最近 10 条命中行原文。设置页
 *    「语音诊断」直接读它，不用再导 logcat。
 * 3. 放宽 tag 与 buffer：-b all + SrSolution/EMvwSession/EMvwSessionLEFT/SrEngine，
 *    兼容车机引擎换 buffer 或改一级 tag 的情况。
 */
public class VoiceIntentService extends Service {
  private static final String TAG = "VoiceIntent";
  // 【v94】这里刻意保留旧包名 "cn.toside.music.mobile.VOICE_INTENT"，不要跟着 applicationId 改。
  // 它是应用内部的广播标识：全仓只有此处定义 + 下方 sendIntent 发送，接收端也走 setPackage(getPackageName())
  // 限定在本应用内，与包名是否一致不影响功能。一旦只改这里而漏掉某个动态注册点，语音广播链会断。
  public static final String ACTION_INTENT = "cn.toside.music.mobile.VOICE_INTENT";
  private static final String CHANNEL_ID = "voice_intent_channel";
  private static final int NOTIFY_ID = 72;

  /** 【v95】心跳 tag：拼写沿用历史日志（Hearbeat），不要"修正"成 Heartbeat */
  private static final String HEARTBEAT_TAG = "VoiceHearbeat";
  private static final long HEARTBEAT_INTERVAL_MS = 60 * 1000;
  /** 读流停滞判定阈值：连心跳都收不到超过这个时长，就认为流卡死 */
  private static final long STALL_THRESHOLD_MS = 3 * 60 * 1000;
  private static final int RECENT_MAX = 10;

  private Thread readerThread;
  private Thread heartbeatThread;
  private Process logcatProcess;
  /** 读线程代数：重建时自增，旧线程退出不再改写新线程的状态 */
  private int readerGen = 0;

  /** 【v79】logcat 流断开后的重连退避序列（无授权时流会立即 EOF，授权补做后自动恢复） */
  private static final long[] RECONNECT_DELAYS_MS = {3000, 10000, 30000};

  /**
   * 【v95】运行时诊断快照（只读内存，不落盘）。由 UtilsModule.getVoiceDiag 读取，
   * 设置页「语音诊断」展示——替代"导 logcat 才能定位"。
   */
  public static final class Diag {
    public static volatile boolean serviceRunning = false;
    public static volatile boolean readerAlive = false;
    public static volatile long serviceStartMs = 0;
    public static volatile long lastStreamStartMs = 0;
    /** 最近一次读到任何（过滤后）日志行的时间，含自身心跳 */
    public static volatile long lastLineMs = 0;
    /** 最近一次命中可解析指令的时间 */
    public static volatile long lastHitMs = 0;
    /** 最近一次向 JS 发广播的时间 */
    public static volatile long lastForwardMs = 0;
    public static volatile int reconnectCount = 0;
    public static volatile int stallRestarts = 0;
    public static volatile long lineCount = 0;
    public static volatile long hitCount = 0;
    public static volatile long forwardCount = 0;
    public static volatile String lastHitType = "";
    public static volatile String lastHitText = "";
    public static volatile String lastRawLine = "";

    private static final ArrayDeque<String> RECENT = new ArrayDeque<>();

    static void addRecent(String entry) {
      synchronized (RECENT) {
        RECENT.addLast(entry);
        while (RECENT.size() > RECENT_MAX) RECENT.removeFirst();
      }
    }

    public static String[] recentEntries() {
      synchronized (RECENT) {
        return RECENT.toArray(new String[0]);
      }
    }

    static void onServiceStart() {
      serviceRunning = true;
      serviceStartMs = System.currentTimeMillis();
      readerAlive = false;
      lastLineMs = 0;
      lastHitMs = 0;
      lastForwardMs = 0;
      lastHitType = "";
      lastHitText = "";
      lastRawLine = "";
      synchronized (RECENT) { RECENT.clear(); }
    }

    static void onServiceStop() {
      serviceRunning = false;
      readerAlive = false;
    }
  }

  @Nullable
  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  @Override
  public void onCreate() {
    super.onCreate();
    Diag.onServiceStart();
    startForegroundWithNotify();
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    startReader();
    startHeartbeat();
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
   * 【v95】心跳线程：每 60s 写一行自己的日志（自己进程的日志无授权也能读到），
   * 用它证明"logcat 流仍在往这里送数据"。同时做停滞检测与强制重建。
   */
  private synchronized void startHeartbeat() {
    if (heartbeatThread != null && heartbeatThread.isAlive()) return;
    heartbeatThread = new Thread(() -> {
      while (!Thread.currentThread().isInterrupted()) {
        try {
          Thread.sleep(HEARTBEAT_INTERVAL_MS);
        } catch (InterruptedException e) {
          break;
        }
        if (Thread.currentThread().isInterrupted()) break;
        // 先发心跳，再判定：本轮的这一行若能读到，lastLineMs 会在下一轮之前被刷新
        Log.d(HEARTBEAT_TAG, "alive");
        long now = System.currentTimeMillis();
        if (Diag.readerAlive && Diag.lastLineMs > 0 && now - Diag.lastLineMs > STALL_THRESHOLD_MS) {
          Diag.stallRestarts++;
          Log.w(TAG, "logcat stream stalled " + (now - Diag.lastLineMs) + "ms, force restart");
          restartReader();
        }
      }
    });
    heartbeatThread.setPriority(Thread.MIN_PRIORITY);
    heartbeatThread.start();
  }

  /**
   * 【v79】读线程改为常驻循环：logcat 流意外结束（含无授权时立即 EOF、系统
   * 杀掉 logcat 子进程等）不再静默退出，按 3s→10s→30s 退避重连；读到过真实
   * 日志则重置退避。授权补做后无需重启 app 即可恢复（最多 30 秒）。
   *
   * 【v95】-b all + 更宽的 tag，兼容车机引擎换 buffer / 改一级 tag；
   * 心跳行也算"读到日志"，用于停滞判定。
   */
  private synchronized void startReader() {
    if (readerThread != null && readerThread.isAlive()) return;
    final int myGen = ++readerGen;
    Diag.lastStreamStartMs = System.currentTimeMillis();
    readerThread = new Thread(() -> {
      int fails = 0;
      while (!Thread.currentThread().isInterrupted()) {
        boolean gotLine = false;
        // 【v95】用局部变量持有本代进程：restartReader 会先起新线程，若仍共享
        // logcatProcess 字段，旧线程的 finally 会把新进程 destroy 掉
        Process proc = null;
        try {
          if (myGen == readerGen) Diag.readerAlive = true;
          // -T 1 从最新一行开始，不回放历史日志（避免启动瞬间旧日志误触发）
          // 【v83】LXVoiceTest：端到端测试指令（log -t LXVoiceTest）验证监听链路
          // 【v84】EMvwSessionLEFT：免唤醒关键词命中行（keywword: <词>）
          // 【v95】-b all 与 SrEngine/EMvwSession 兜底，加心跳 tag
          proc = Runtime.getRuntime().exec(new String[]{
            "logcat", "-T", "1", "-v", "brief", "-b", "all",
            "SrSolution:V", "EMvwSession:I", "EMvwSessionLEFT:V", "SrEngine:V",
            "LXVoiceTest:V", HEARTBEAT_TAG + ":V", "*:S"
          });
          logcatProcess = proc;
          BufferedReader reader = new BufferedReader(
            new InputStreamReader(proc.getInputStream()), 8192);
          String line;
          while (!Thread.currentThread().isInterrupted() && (line = reader.readLine()) != null) {
            // 头部行不算真实日志：无授权时只有头部行，需保持退避节奏
            if (!line.startsWith("---------")) {
              gotLine = true;
              if (myGen == readerGen) {
                Diag.lastLineMs = System.currentTimeMillis();
                Diag.lineCount++;
                if (line.length() > 300) {
                  Diag.lastRawLine = line.substring(0, 300);
                } else {
                  Diag.lastRawLine = line;
                }
              }
            }
            handleLogLine(line);
          }
        } catch (Exception e) {
          Log.w(TAG, "logcat reader exited", e);
        } finally {
          if (proc != null) proc.destroy();
          if (logcatProcess == proc) logcatProcess = null;
        }
        if (Thread.currentThread().isInterrupted()) break;
        if (gotLine) fails = 0;
        long delay = RECONNECT_DELAYS_MS[Math.min(fails, RECONNECT_DELAYS_MS.length - 1)];
        fails++;
        if (myGen == readerGen) Diag.reconnectCount++;
        Log.w(TAG, "logcat stream ended, reconnect in " + delay + "ms");
        try {
          Thread.sleep(delay);
        } catch (InterruptedException e) {
          break;
        }
      }
      if (myGen == readerGen) Diag.readerAlive = false;
    });
    readerThread.setPriority(Thread.MIN_PRIORITY);
    readerThread.start();
  }

  /** 【v95】强制重建读流（停滞自愈）：先停旧的（destroy 会让 readLine 返回），再起新的 */
  private synchronized void restartReader() {
    Thread old = readerThread;
    readerThread = null;
    readerGen++; // 旧线程的收尾不再改写 Diag
    if (old != null) old.interrupt();
    if (logcatProcess != null) {
      logcatProcess.destroy();
      logcatProcess = null;
    }
    Diag.readerAlive = false;
    startReader();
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
    // 【v95】诊断计数：JS 侧用它和"实际收到的条数"对比，判断广播接收端是否丢失
    Diag.lastForwardMs = System.currentTimeMillis();
    Diag.forwardCount++;
    Diag.lastHitMs = Diag.lastForwardMs;
    Diag.hitCount++;
    Diag.lastHitType = type;
    String snippet = text.length() > 60 ? text.substring(0, 60) + '…' : text;
    Diag.lastHitText = snippet;
    Diag.addRecent("[" + type + "] " + snippet);
  }

  @Override
  public void onDestroy() {
    if (readerThread != null) readerThread.interrupt();
    if (heartbeatThread != null) heartbeatThread.interrupt();
    if (logcatProcess != null) logcatProcess.destroy();
    Diag.onServiceStop();
    super.onDestroy();
  }
}
