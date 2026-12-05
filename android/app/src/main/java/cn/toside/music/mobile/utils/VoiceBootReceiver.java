package cn.toside.music.mobile.utils;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

/**
 * 【v96】开机自启：冷启后把语音服务拉起来，用户不必先手动打开 app。
 *
 * 为什么需要它：START_STICKY 只覆盖"进程被系统杀掉后重建"，**不管断电冷启**。
 * 车机每天冷启，v95 及之前必须手动开一次 app 才有语音。
 *
 * 三个 action 都要收：
 * - BOOT_COMPLETED：标准开机广播；
 * - QUICKBOOT_POWERON：国内车机快启（记录仪清单实证），STR 唤醒场景常只有这个；
 * - com.htc.intent.action.QUICKBOOT_POWERON：老 HTC 命名，部分车机沿用。
 *
 * 两条硬约束：
 * 1. 未开过语音功能（prefs voice_enabled=false）不启动——首次安装必须用户手动开一次，
 *    这是有意的：没开过语音的机器不该被服务常驻。
 * 2. 失败静默：冷启时 RN 还没起，任何 toast/弹窗都没有意义，而且会打扰。
 */
public class VoiceBootReceiver extends BroadcastReceiver {
  private static final String TAG = "VoiceBoot";

  @Override
  public void onReceive(Context context, Intent intent) {
    String action = intent.getAction();
    if (action == null) return;
    if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
      && !"android.intent.action.QUICKBOOT_POWERON".equals(action)
      && !"com.htc.intent.action.QUICKBOOT_POWERON".equals(action)) {
      return;
    }

    long now = System.currentTimeMillis();
    // 【v96】自检标记：诊断卡显示"开机广播已收到/未收到"。
    // 车机 ROM 普遍有自启动管理，没有这个标记就无法区分"代码没跑"和"ROM 拦了"。
    VoiceIntentService.Diag.bootReceivedMs = now;

    try {
      SharedPreferences sp = context.getSharedPreferences(VoiceIntentService.PREFS, Context.MODE_PRIVATE);
      sp.edit().putLong(VoiceIntentService.KEY_BOOT_AT, now).apply();
      if (!sp.getBoolean(VoiceIntentService.KEY_ENABLED, false)) {
        Log.d(TAG, "boot received but voice disabled, skip");
        return;
      }
      // 让服务在 15s 内用静默通知（IMPORTANCE_MIN + no sound），避免开机就占通知栏
      sp.edit().putLong(VoiceIntentService.KEY_BOOT_SILENT_UNTIL, now + 15 * 1000L).apply();

      Intent svc = new Intent(context, VoiceIntentService.class);
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(svc);
      else context.startService(svc);
      Log.d(TAG, "voice service started from boot");
    } catch (Exception e) {
      // 失败静默：冷启阶段无人可提示，也不能让接收器崩掉
      Log.w(TAG, "start voice service from boot failed", e);
    }
  }
}
