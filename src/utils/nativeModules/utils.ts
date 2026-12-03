import { AppState, NativeEventEmitter, NativeModules } from 'react-native'

const { UtilsModule } = NativeModules

export const exitApp = UtilsModule.exitApp

export const getSupportedAbis = UtilsModule.getSupportedAbis

// 【改造】开/关沉浸式全屏（隐藏状态栏 + 导航栏），由设置项「启动即全屏」驱动
export const setFullscreen = (enable: boolean) => UtilsModule.setFullscreen(enable) as void

export const installApk = (filePath: string, fileProviderAuthority: string) => UtilsModule.installApk(filePath, fileProviderAuthority)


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

/**
 * 【v83】一键授权结果：
 * - ok: pm grant 是否执行成功（不含授权是否生效，生效与否调 getVoiceAuthDiag 复检）
 * - stage: connect=连不上 adbd(5555) / auth=等待车机屏幕确认 / cmd=命令失败 / ''=成功
 * - detail: adbd 回显或异常信息
 */
export interface AdbGrantResult {
  ok: boolean
  stage: string
  detail: string
}
export const grantReadLogsViaAdb = UtilsModule.grantReadLogsViaAdb as () => Promise<AdbGrantResult>
/** 【v83】一键授权通道执行任意 shell 命令（端到端测试用） */
export const adbShell = UtilsModule.adbShell as (cmd: string) => Promise<AdbGrantResult>

// 【v79】不再静默吞异常：调用方负责 catch 并提示（voice_service_start_failed）
export const setVoiceIntentService = (enable: boolean) => {
  return UtilsModule.setVoiceIntentService(enable) as Promise<boolean>
}

export interface VoiceIntentParams {
  type: 'sr20055' | 'sr20051' | 'mvw' | 'lxdiag'
  text: string
  /** 20051 时的 intent JSON 字符串 */
  intent?: string
}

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
