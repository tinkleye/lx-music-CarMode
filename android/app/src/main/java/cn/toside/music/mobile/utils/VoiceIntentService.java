package cn.toside.music.mobile.utils;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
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
 * 【v72】星途语音搜歌：前台服务实时读 logcat，过滤车机语音引擎的识别帧，
 * 解析出整句后以应用内广播发给 UtilsModule（持有 ReactContext）转发给 JS 处理。
 *
 * 【v95】心跳 + 停滞自愈 + 运行时诊断快照（Diag）。
 *
 * 【v96】在 v95 基础上补四件事（"语音用着用着失效"的结构性治理）：
 * 1. 环形队列 + 单调 seq：广播之外再留一份内存副本（32 条 / 120s 过期）。
 *    开机自启后服务先于 RN 起来时广播无人接收，JS 挂载后按 seq 补发——
 *    这是 v95 "广播无人接收=永久丢失"的兜底。
 * 2. GKAI 通道采集（记录仪实证的非 SrSolution 通道）+ srResult 纯文本兜底。
 *    GKAI 只采集不执行，执行开关在 JS 侧，避免逐字帧一句话触发多次搜索。
 * 3. 管道参数收紧：心跳 20s、停滞 90s；重连前 3 次恒定 3s（对齐记录仪的
 *    "Failed to start logcat, retrying in 3s"），之后才退避到 10/30s。
 * 4. buffer 改成 main,system（去掉极吵的 events），保留一键切回 all 的
 *    兼容开关——不做"空流自适应"：心跳写进 main，lineCount 永远在涨，
 *    那个判据永远不成立。
 */
public class VoiceIntentService extends Service {
  private static final String TAG = "VoiceIntent";
  // 【v94】这里刻意保留旧包名 "cn.toside.music.mobile.VOICE_INTENT"，不要跟着 applicationId 改。
  // 它是应用内部的广播标识：全仓只有此处定义 + 下方 sendIntent 发送，接收端也走 setPackage(getPackageName())
  // 限定在本应用内，与包名是否一致不影响功能。一旦只改这里而漏掉某个动态注册点，语音广播链会断。
  public static final String ACTION_INTENT = "cn.toside.music.mobile.VOICE_INTENT";
  private static final String CHANNEL_ID = "voice_intent_channel";
  /** 【v96】静默 channel：Android 的 channel importance 创建后不可改，想让通知静音只能换新 id */
  private static final String CHANNEL_SILENT_ID = "voice_intent_silent";
  private static final int NOTIFY_ID = 72;

  /** 【v96】原生运行时配置（UtilsModule / BootReceiver 共用） */
  public static final String PREFS = "voice_runtime";
  public static final String KEY_PIPE_ALL = "pipe_all";
  public static final String KEY_ENABLED = "voice_enabled";
  public static final String KEY_BOOT_SILENT_UNTIL = "boot_silent_until";
  public static final String KEY_BOOT_AT = "boot_at";

  /** 【v95】心跳 tag：拼写沿用历史日志（Hearbeat），不要"修正"成 Heartbeat */
  private static final String HEARTBEAT_TAG = "VoiceHearbeat";
  /** 【v96】心跳 60s→20s：车机 logcat 卡住后要在 1 分钟内被发现，不能等 3 分钟 */
  private static final long HEARTBEAT_INTERVAL_MS = 20 * 1000;
  /** 【v96】停滞判定 180s→90s：连自己的心跳都收不到 90s，就认为流卡死 */
  private static final long STALL_THRESHOLD_MS = 90 * 1000;
  private static final int RECENT_MAX = 10;

  /** 【v96】队列：32 条、120s 过期。static 成立的前提是 Service 与 RN 同进程（清单无 android:process） */
  private static final int QUEUE_MAX = 32;
  private static final long QUEUE_TTL_MS = 120 * 1000L;
  private static final ArrayDeque<QueuedEvent> QUEUE = new ArrayDeque<>();
  private static volatile long SEQ = 0;
  /** 【v96】当前服务实例，供 UtilsModule 切换 buffer 后立刻重建读流 */
  private static volatile VoiceIntentService INSTANCE = null;

  private Thread readerThread;
  private Thread heartbeatThread;
  private Process logcatProcess;
  /** 读线程代数：重建时自增，旧线程退出不再改写新线程的状态 */
  private int readerGen = 0;

  /** 【v96】buffer 模式：false=main,system（默认） true=all（兼容开关） */
  private static volatile boolean useAllBuffer = false;

  /** 【v96】一条待补发的指令 */
  static final class QueuedEvent {
    final long seq;
    final String type;
    final String text;
    final String intent;
    final long ts;

    QueuedEvent(long seq, String type, String text, @Nullable String intent, long ts) {
      this.seq = seq;
      this.type = type;
      this.text = text;
      this.intent = intent;
      this.ts = ts;
    }
  }

  /**
   * 【v95】运行时诊断快照（只读内存，不落盘）。由 UtilsModule.getVoiceDiag 读取，
   * 设置页「语音诊断」展示——替代"导 logcat 才能定位"。
   *
   * 【v96】新增：分通道计数（perTag）、队列长度、最近语音行时间、buffer 模式、
   * 免唤醒关键词拼写、开机广播自检标记。
   */
  public static final class Diag {
    public static volatile boolean serviceRunning = false;
    public static volatile boolean readerAlive = false;
    public static volatile long serviceStartMs = 0;
    public static volatile long lastStreamStartMs = 0;
    /** 最近一次读到任何（过滤后）日志行的时间，含自身心跳 */
    public static volatile long lastLineMs = 0;
    /** 【v96】最近一次读到"真语音行"的时间（不含心跳/LXVoiceTest）——诊断"引擎静默"用 */
    public static volatile long lastVoiceLineMs = 0;
    /** 最近一次命中可解析指令的时间 */
    public static volatile long lastHitMs = 0;
    /** 最近一次向 JS 发广播的时间 */
    public static volatile long lastForwardMs = 0;
    public static volatile int reconnectCount = 0;
    public static volatile int stallRestarts = 0;
    public static volatile long lineCount = 0;
    public static volatile long hitCount = 0;
    public static volatile long forwardCount = 0;
    /** 【v96】分通道命中计数 */
    public static volatile int cSr20055 = 0;
    public static volatile int cSr20051 = 0;
    public static volatile int cMvw = 0;
    public static volatile int cGkai = 0;
    public static volatile int cSrtext = 0;
    /** 【v96】队列里还能补发的条数 */
    public static volatile int pending = 0;
    /** 【v96】当前 buffer 模式：main,system / all */
    public static volatile String pipeMode = "main,system";
    /** 【v96】EMvwSessionLEFT 实际用的拼写：keywword / keyword */
    public static volatile String keywordSpelling = "";
    /** 【v96】开机广播自检：最后一次收到 BOOT/QUICKBOOT 的时间（0=从未收到，ROM 拦了自启） */
    public static volatile long bootReceivedMs = 0;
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
      lastVoiceLineMs = 0;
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
    INSTANCE = this;
    // 【v96】开机自启时读流先于用户操作，按 prefs 决定是否用静默通知
    SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
    useAllBuffer = sp.getBoolean(KEY_PIPE_ALL, false);
    Diag.pipeMode = useAllBuffer ? "all" : "main,system";
    Diag.onServiceStart();
    startForegroundWithNotify();
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    // 【v96】START_STICKY 重建（intent==null）时若用户已关掉语音，不要再复活常驻服务。
    // 主动启动（JS / BootReceiver）intent 不为空，不受这条影响。
    if (intent == null) {
      try {
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (!sp.getBoolean(KEY_ENABLED, false)) {
          Log.d(TAG, "sticky restart but voice disabled, stop self");
          stopSelf();
          return START_NOT_STICKY;
        }
      } catch (Exception ignore) {}
    }
    startReader();
    startHeartbeat();
    return START_STICKY;
  }

  /** 【v96】静默判定：BootReceiver 会在拉起前写 boot_silent_until = now + 15s */
  private boolean shouldBeSilent() {
    try {
      SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
      return sp.getLong(KEY_BOOT_SILENT_UNTIL, 0) > System.currentTimeMillis();
    } catch (Exception e) {
      return false;
    }
  }

  private void startForegroundWithNotify() {
    NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    boolean silent = shouldBeSilent();
    String title = silent ? "语音待命" : "星途语音搜歌运行中";
    Notification notification;
    if (Build.VERSION.SDK_INT >= 26) {
      // 【v96】静默用独立 channel：importance 一旦创建不可改，只能新建 id
      String channelId = silent ? CHANNEL_SILENT_ID : CHANNEL_ID;
      NotificationChannel channel = new NotificationChannel(channelId,
        silent ? "语音待命" : "星途语音搜歌",
        silent ? NotificationManager.IMPORTANCE_MIN : NotificationManager.IMPORTANCE_LOW);
      channel.setShowBadge(false);
      channel.setSound(null, null);
      if (silent) {
        channel.enableVibration(false);
        channel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
      }
      nm.createNotificationChannel(channel);
      // 注意：Notification.Builder.setSilent 是 @hide，编译报 cannot find symbol；
      // 统一用 NotificationCompat.Builder（setSilent 是公开 API），两个分支只差 channelId
      notification = new NotificationCompat.Builder(this, channelId)
        .setContentTitle(title)
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .setSilent(true)
        .setPriority(NotificationCompat.PRIORITY_MIN)
        .build();
    } else {
      notification = new NotificationCompat.Builder(this)
        .setContentTitle(title)
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .setSilent(true)
        .build();
    }
    startForeground(NOTIFY_ID, notification);
  }

  /**
   * 【v95】心跳线程：每 20s 写一行自己的日志（自己进程的日志无授权也能读到），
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
   * 【v79】读线程常驻循环：logcat 流意外结束（含无授权时立即 EOF、系统杀掉
   * logcat 子进程等）按退避重连；读到过真实日志则重置退避。
   *
   * 【v96】重连策略改成"前 3 次恒定 3s"（记录仪实证：3s 短重试恢复最快），
   * 之后才走 10/30s；buffer 由 useAllBuffer 控制，切换后会重建读流。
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
          // 【v83】LXVoiceTest：端到端测试指令（log -t LXVoiceTest）
          // 【v84】EMvwSessionLEFT：免唤醒关键词命中行（keywword: <词>）
          // 【v95】心跳 tag 进白名单，用于停滞判定
          // 【v96】默认 main,system（去掉极吵的 events）；GKAI 采集；LXQueue 测队列
          String buffers = useAllBuffer ? "all" : "main,system";
          Diag.pipeMode = buffers;
          proc = Runtime.getRuntime().exec(new String[]{
            "logcat", "-T", "1", "-v", "brief", "-b", buffers,
            // 【v98】SrSolutiontucao11 是 srResult 整行的真实 tag（`srResult = 原话`）。
            // logcat 的 tag 过滤是精确匹配，`SrSolution:V` 放不过它——v72~v97 的
            // 「文本兜底」通道因此一条都没读到（诊断里恒为 0）。加这一项后，
            // 每条指令都有一条人类可读整行，与车机助手走的是同一条路。
            "SrSolution:V", "SrSolutiontucao11:V", "EMvwSession:I", "EMvwSessionLEFT:V",
            "SrEngine:V", "GKAI:V",
            "LXVoiceTest:V", "LXQueue:V", HEARTBEAT_TAG + ":V", "*:S"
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
        // 【v96】前 3 次 3s 恒定，之后 10s / 30s
        long delay = fails < 3 ? 3000L : (fails < 5 ? 10000L : 30000L);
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

  /** 【v96】切换 buffer 模式（兼容开关）。同时落盘，重启 app / 冷启后保持 */
  public static void applyPipeMode(boolean all) {
    useAllBuffer = all;
    Diag.pipeMode = all ? "all" : "main,system";
    VoiceIntentService svc = INSTANCE;
    if (svc != null) svc.restartReader();
  }

  /** 【v96】队列里"还能补发"的条数（过滤掉已过期的），供诊断卡显示 */
  public static int pendingCount() {
    long now = System.currentTimeMillis();
    int n = 0;
    synchronized (QUEUE) {
      for (QueuedEvent e : QUEUE) {
        if (now - e.ts <= QUEUE_TTL_MS) n++;
      }
    }
    return n;
  }

  /** 【v96】读队列：返回 seq > lastSeq 且未过期的指令，附带当前 SEQ 供 JS 判断进程是否重启 */
  public static JSONObject drainSince(long lastSeq) throws JSONException {
    JSONObject out = new JSONObject();
    JSONArray arr = new JSONArray();
    long now = System.currentTimeMillis();
    long cur;
    synchronized (QUEUE) {
      cur = SEQ;
      for (QueuedEvent e : QUEUE) {
        if (e.seq <= lastSeq) continue;
        if (now - e.ts > QUEUE_TTL_MS) continue;
        JSONObject o = new JSONObject();
        o.put("seq", e.seq);
        o.put("type", e.type);
        o.put("text", e.text);
        if (e.intent != null) o.put("intent", e.intent);
        o.put("ts", e.ts);
        arr.put(o);
      }
      Diag.pending = QUEUE.size();
    }
    out.put("seq", cur);
    out.put("events", arr);
    return out;
  }

  private void handleLogLine(String line) {
    try {
      final String msg20055 = "onSRMsgProc_: 20055";
      int idx = line.indexOf(msg20055);
      if (idx >= 0) {
        if (handleSr20055(line.substring(idx + msg20055.length()).trim())) {
          Diag.cSr20055++;
          markVoiceLine();
        }
        return;
      }
      final String msg20051 = "onSRMsgProc_: 20051";
      idx = line.indexOf(msg20051);
      if (idx >= 0) {
        // 【v96】20051 成功后直接 return：整行里通常也含 srResult，
        // 不阻断会同一句话再走一次纯文本兜底 → 重复执行
        if (handleSr20051(line.substring(idx + msg20051.length()).trim())) {
          Diag.cSr20051++;
          markVoiceLine();
        }
        return;
      }
      // 【v84】免唤醒关键词命中行：I/EMvwSessionLEFT(pid): keywword: <词>。
      // 【v96】部分 ROM 会修正成 keyword，两种拼写都认，实际拼写写进诊断。
      idx = line.indexOf("EMvwSessionLEFT");
      if (idx >= 0) {
        int kw = line.indexOf("keywword: ", idx);
        String used = "keywword";
        if (kw < 0) {
          kw = line.indexOf("keyword: ", idx);
          used = "keyword";
        }
        if (kw >= 0) {
          Diag.keywordSpelling = used;
          String word = line.substring(kw + used.length() + 2).trim();
          if (!word.isEmpty()) {
            sendIntent("mvw", word, null);
            Diag.cMvw++;
            markVoiceLine();
          }
        }
        return;
      }
      // 【v96】GKAI 通道（记录仪实证）：只采集不执行，执行开关在 JS 侧，
      // 避免逐字帧（setAsr 分段输出）让一句话触发多次搜索。
      if (line.contains("GKAI")) {
        int asr = line.indexOf("setAsr");
        if (asr >= 0) {
          String tail = line.substring(asr + "setAsr".length()).trim();
          if (tail.startsWith(":")) tail = tail.substring(1).trim();
          else if (tail.startsWith("=")) tail = tail.substring(1).trim();
          if (!tail.isEmpty()) {
            if (tail.length() > 120) tail = tail.substring(0, 120);
            sendIntent("gkai", tail, null);
            Diag.cGkai++;
            markVoiceLine();
          }
        }
        return;
      }
      // 【v96】纯文本兜底（车机助手实证：它匹配人类可读整行，比解 JSON 抗 ROM 改动）
      int sr = line.indexOf("srResult = ");
      if (sr >= 0) {
        String text = line.substring(sr + "srResult = ".length()).trim();
        if (text.endsWith("}")) text = text.substring(0, text.length() - 1).trim();
        if (text.length() > 1 && text.startsWith("\"") && text.endsWith("\"")) {
          text = text.substring(1, text.length() - 1).trim();
        }
        if (!text.isEmpty()) {
          sendIntent("srtext", text, null);
          Diag.cSrtext++;
          markVoiceLine();
        }
        return;
      }
      // 【v83】端到端测试指令行；【v96】LXQueue 专测队列补发
      idx = line.indexOf("LXVoiceTest");
      if (idx >= 0 && line.indexOf(": ", idx) >= 0) {
        String content = line.substring(line.indexOf(": ", idx) + 2).trim();
        if (!content.isEmpty()) sendIntent("lxdiag", content, null);
        return;
      }
      idx = line.indexOf("LXQueue");
      if (idx >= 0 && line.indexOf(": ", idx) >= 0) {
        String content = line.substring(line.indexOf(": ", idx) + 2).trim();
        if (!content.isEmpty()) sendIntent("lxqueue", content, null);
      }
    } catch (Exception e) {
      // 单行解析失败直接忽略，不影响后续行
    }
  }

  /** 【v96】只有真语音行才刷新，用于区分"管道活着"与"引擎在说话" */
  private void markVoiceLine() {
    Diag.lastVoiceLineMs = System.currentTimeMillis();
  }

  /** 逐字识别帧：只处理 ls=true 的终帧，拼接出完整整句发给 JS */
  private boolean handleSr20055(String json) throws JSONException {
    JSONObject obj = new JSONObject(json);
    JSONObject text = obj.optJSONObject("text");
    if (text == null || !text.optBoolean("ls", false)) return false;
    JSONArray ws = text.optJSONArray("ws");
    if (ws == null) return false;
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < ws.length(); i++) {
      JSONArray cw = ws.getJSONObject(i).optJSONArray("cw");
      if (cw == null) continue;
      for (int j = 0; j < cw.length(); j++) {
        sb.append(cw.getJSONObject(j).optString("w", ""));
      }
    }
    String sentence = sb.toString().trim();
    if (sentence.isEmpty()) return false;
    sendIntent("sr20055", sentence, null);
    return true;
  }

  /** 云端语义帧：整包 intent JSON 发给 JS（槽位过滤/云端推荐结果由 JS 解析） */
  private boolean handleSr20051(String json) throws JSONException {
    JSONObject obj = new JSONObject(json);
    JSONObject intent = obj.optJSONObject("intent");
    if (intent == null) return false;
    // 【v79】intent.text 是 TTS 播报文案（"请欣赏..."），用户原话在 normal_text；
    // 优先取原话，取不到再回退 text
    String text = intent.optString("normal_text", "");
    if (text.isEmpty()) text = intent.optString("text", "");
    if (text.isEmpty()) return false;
    sendIntent("sr20051", text, intent.toString());
    return true;
  }

  /**
   * 【v96】广播 + 入队。广播仍是主路径（不改变已跑通的链路）；队列只做兜底：
   * 服务先于 RN 起来时广播无人接收，JS 挂载后 drainSince 补发。
   */
  private void sendIntent(String type, String text, @Nullable String intentJson) {
    long seq;
    long now = System.currentTimeMillis();
    synchronized (QUEUE) {
      seq = ++SEQ;
      while (!QUEUE.isEmpty() && now - QUEUE.peekFirst().ts > QUEUE_TTL_MS) QUEUE.removeFirst();
      QUEUE.addLast(new QueuedEvent(seq, type, text, intentJson, now));
      while (QUEUE.size() > QUEUE_MAX) QUEUE.removeFirst();
      Diag.pending = QUEUE.size();
    }

    Intent intent = new Intent(ACTION_INTENT);
    intent.setPackage(getPackageName());
    intent.putExtra("type", type);
    intent.putExtra("text", text);
    intent.putExtra("seq", seq);
    if (intentJson != null) intent.putExtra("intent", intentJson);
    sendBroadcast(intent);
    // 【v95】诊断计数：JS 侧用它和"实际收到的条数"对比，判断广播接收端是否丢失
    Diag.lastForwardMs = now;
    Diag.forwardCount++;
    Diag.lastHitMs = now;
    Diag.hitCount++;
    Diag.lastHitType = type;
    String snippet = text.length() > 60 ? text.substring(0, 60) + '…' : text;
    Diag.lastHitText = snippet;
    Diag.addRecent("[" + type + "] " + snippet);
  }

  @Override
  public void onDestroy() {
    if (INSTANCE == this) INSTANCE = null;
    if (readerThread != null) readerThread.interrupt();
    if (heartbeatThread != null) heartbeatThread.interrupt();
    if (logcatProcess != null) logcatProcess.destroy();
    Diag.onServiceStop();
    super.onDestroy();
  }
}
