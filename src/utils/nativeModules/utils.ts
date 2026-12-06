import { AppState, NativeEventEmitter, NativeModules } from 'react-native'

const { UtilsModule } = NativeModules

export const exitApp = UtilsModule.exitApp

export const getSupportedAbis = UtilsModule.getSupportedAbis

// 【改造】开/关沉浸式全屏（隐藏状态栏 + 导航栏），由设置项「启动即全屏」驱动
export const setFullscreen = (enable: boolean) => UtilsModule.setFullscreen(enable) as void

export const installApk = (filePath: string, fileProviderAuthority: string) => UtilsModule.installApk(filePath, fileProviderAuthority)

/**
 * 【v97】读取 APK 包内声明的版本信息（原生 getPackageArchiveInfo）。
 * 文件不存在 / 解析不出包信息 → null（说明下到的内容不是合法 APK）。
 */
export interface ApkInfo {
  versionCode: number
  versionName: string
  packageName: string
}
export const getApkVersionCode = (filePath: string) => UtilsModule.getApkVersionCode(filePath) as Promise<ApkInfo | null>


export const screenkeepAwake = () => {
  if (global.lx.isScreenKeepAwake) return
  global.lx.isScreenKeepAwake = true
  UtilsModule.screenkeepAwake()
}
export const screenUnkeepAwake = () => {
  // console.log('screenUnkeepAwake')
  if (!global.lx.isScreenKeepAwake) return
  global.lx.isScreenKeepAwake = false
  UtilsModule.screenUnkeepAwake()
}

export const getWIFIIPV4Address = UtilsModule.getWIFIIPV4Address as () => Promise<string>

export const getDeviceName = async(): Promise<string> => {
  return UtilsModule.getDeviceName().then((deviceName: string) => deviceName || 'Unknown')
}

export const isNotificationsEnabled = UtilsModule.isNotificationsEnabled as () => Promise<boolean>

export const requestNotificationPermission = async() => new Promise<boolean>((resolve) => {
  let subscription = AppState.addEventListener('change', (state) => {
    if (state != 'active') return
    subscription.remove()
    setTimeout(() => {
      void isNotificationsEnabled().then(resolve)
    }, 1000)
  })
  UtilsModule.openNotificationPermissionActivity().then((result: boolean) => {
    if (result) return
    subscription.remove()
    resolve(false)
  })
})

export const shareText = async(shareTitle: string, title: string, text: string): Promise<void> => {
  UtilsModule.shareText(shareTitle, title, text)
}

export const getSystemLocales = async(): Promise<string> => {
  return UtilsModule.getSystemLocales()
}

export const onScreenStateChange = (handler: (state: 'ON' | 'OFF') => void): () => void => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  const eventEmitter = new NativeEventEmitter(UtilsModule)
  const eventListener = eventEmitter.addListener('screen-state', event => {
    handler(event.state as 'ON' | 'OFF')
  })

  return () => {
    eventListener.remove()
  }
}

export const getWindowSize = async(): Promise<{ width: number, height: number }> => {
  return UtilsModule.getWindowSize()
}

export const onWindowSizeChange = (handler: (size: { width: number, height: number }) => void): () => void => {
  UtilsModule.listenWindowSizeChanged()
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  const eventEmitter = new NativeEventEmitter(UtilsModule)
  const eventListener = eventEmitter.addListener('screen-size-changed', event => {
    handler(event as { width: number, height: number })
  })

  return () => {
    eventListener.remove()
  }
}

export const isIgnoringBatteryOptimization = async(): Promise<boolean> => {
  return UtilsModule.isIgnoringBatteryOptimization()
}

export const requestIgnoreBatteryOptimization = async() => new Promise<boolean>((resolve) => {
  let subscription = AppState.addEventListener('change', (state) => {
    if (state != 'active') return
    subscription.remove()
    setTimeout(() => {
      void isIgnoringBatteryOptimization().then(resolve)
    }, 1000)
  })
  UtilsModule.requestIgnoreBatteryOptimization().then((result: boolean) => {
    if (result) return
    subscription.remove()
    resolve(false)
  })
})

// 【v63】Android 11+ 写公共目录/U 盘需「所有文件访问」权限
export const isAllFilesAccessGranted = UtilsModule.isAllFilesAccessGranted as () => Promise<boolean>

export const requestAllFilesAccess = async() => new Promise<boolean>((resolve) => {
  let subscription = AppState.addEventListener('change', (state) => {
    if (state != 'active') return
    subscription.remove()
    setTimeout(() => {
      void isAllFilesAccessGranted().then(resolve)
    }, 1000)
  })
  UtilsModule.requestAllFilesAccess().then((result: boolean) => {
    if (result) return
    subscription.remove()
    resolve(false)
  })
})

// 【v72】星途语音搜歌：READ_LOGS 权限检测（logcat 试读）与服务启停
export const isVoiceLogReadable = UtilsModule.isVoiceLogReadable as () => Promise<boolean>

/**
 * 【v99】重启应用：pm grant 写入后必须重建进程才生效（实车实测），
 * 授权弹窗里一键重启用。调用后进程会在约 120ms 内结束，不要再依赖返回值。
 */
export const restartApp = UtilsModule.restartApp as () => Promise<boolean>

/**
 * 【v109】把本应用带到前台（语音「打开车载音乐」）。不动任务栈、不杀进程，播放继续。
 */
export const launchSelf = UtilsModule.launchSelf as () => Promise<boolean>

/**
 * 【v82】语音授权三层自检（app 内完成，弹窗展示定位断点）：
 * - perm:   pm grant 层 1=已授予 0=未授予
 * - appops: AppOps 层 -1=op 不存在/查询失败 0=allow 1=ignore 2=errored 3=default
 * - lines:  实读层 logcat 试读其他进程行数 -1=读取失败
 */
export interface VoiceAuthDiag {
  perm: number
  appops: number
  lines: number
}
export const getVoiceAuthDiag = UtilsModule.getVoiceAuthDiag as () => Promise<VoiceAuthDiag>

// 【v79】不再静默吞异常：调用方负责 catch 并提示（voice_service_start_failed）
export const setVoiceIntentService = (enable: boolean) => {
  return UtilsModule.setVoiceIntentService(enable) as Promise<boolean>
}

/**
 * 【v95】语音运行时诊断（原生内存快照，秒级刷新，不写磁盘）：
 * - running / readerAlive：服务与读线程是否活着
 * - reconnects / stalls：读流重连次数 / 被判停滞强制重建次数
 * - lines / hits / forwards：读到的日志行、命中的指令、向界面转发的次数
 * - *Ago：距各事件发生过的毫秒数，-1 = 从未发生
 * - receiverRegistered：原生广播接收器是否挂上
 */
export interface VoiceRuntimeDiag {
  running: boolean
  readerAlive: boolean
  receiverRegistered: boolean
  reconnects: number
  stalls: number
  serviceUpAgo: number
  lastLineAgo: number
  lastHitAgo: number
  lastForwardAgo: number
  streamUpAgo: number
  lines: number
  hits: number
  forwards: number
  lastHitType: string
  lastHitText: string
  lastRawLine: string
  recent: string[]
  /** 【v96】最近一次"真语音行"距今（不含心跳），用于区分管道活着与引擎在说话 */
  lastVoiceLineAgo: number
  /** 【v96】分通道命中计数 */
  cSr20055: number
  cSr20051: number
  cMvw: number
  cGkai: number
  cSrtext: number
  /** 【v96】队列里还能补发的条数 */
  pending: number
  /** 【v96】当前 logcat buffer：main,system / all */
  pipeMode: string
  /** 【v96】EMvwSessionLEFT 实际拼写：keywword / keyword */
  keywordSpelling: string
  /** 【v96】最近一次收到开机广播距今（-1 = 从未收到，说明 ROM 拦了自启） */
  bootReceivedAgo: number
}
export const getVoiceDiag = UtilsModule.getVoiceDiag as () => Promise<VoiceRuntimeDiag>

/** 【v95】车机语音引擎最近有没有输出识别帧（一次性 dump，不跟随） */
export interface VoiceLogProbe {
  /** 过滤后读到的总行数，0 = 车机引擎这段时间没往这些 tag 输出 */
  total: number
  /** 含 20055/20051 帧的行数 */
  frames: number
  /** 含免唤醒关键词（keywword）的行数 */
  mvw: number
  /** 最后一行原文（截断 200 字符） */
  lastLine: string
}
export const probeVoiceLogs = UtilsModule.probeVoiceLogs as () => Promise<VoiceLogProbe>

/** 【v95】重挂语音广播接收器（服务在发、界面收不到时由看门狗调用） */
export const ensureVoiceIntentReceiver = UtilsModule.ensureVoiceIntentReceiver as () => Promise<boolean>

export interface VoiceIntentParams {
  type: 'sr20055' | 'sr20051' | 'mvw' | 'gkai' | 'srtext' | 'lxdiag' | 'lxqueue'
  text: string
  /** 20051 时的 intent JSON 字符串 */
  intent?: string
  /** 【v96】原生单调序号，用于队列补发去重 */
  seq?: number
}

/** 【v96】队列里的一条指令 */
export interface VoiceQueuedEvent {
  seq: number
  type: string
  text: string
  intent?: string
  ts: number
}

/** 【v96】队列快照：seq 为原生当前序号（小于本地游标说明进程重启过） */
export interface VoiceQueueDump {
  seq: number
  events: VoiceQueuedEvent[]
}

/** 【v96】拉取 seq > lastSeq 的队列指令（广播之外的第二条投递路径） */
export const consumeVoiceIntents = (lastSeq: number) =>
  UtilsModule.consumeVoiceIntents(lastSeq) as Promise<VoiceQueueDump>

/** 【v96】切换 logcat buffer：false=main,system（默认）true=all（兼容模式） */
export const setVoicePipeMode = (all: boolean) =>
  UtilsModule.setVoicePipeMode(all) as Promise<boolean>

/** 【v96】写入"语音已开启"标记，供开机自启判断 */
export const setVoiceEnabledFlag = (enabled: boolean) =>
  UtilsModule.setVoiceEnabledFlag(enabled) as Promise<boolean>

export const onVoiceIntent = (handler: (params: VoiceIntentParams) => void): (() => void) => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  const eventEmitter = new NativeEventEmitter(UtilsModule)
  const eventListener = eventEmitter.addListener('voice-intent', event => {
    handler(event as VoiceIntentParams)
  })

  return () => {
    eventListener.remove()
  }
}
