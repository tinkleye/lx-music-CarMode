import { version } from '../../../package.json'

export interface ProgressInfo {
  total: number
  current: number
}

export interface VersionInfo {
  version: string
  desc: string
  history?: LX.VersionInfo[]
}

export interface InitState {
  showModal: boolean
  versionInfo: {
    version: string
    newVersion: VersionInfo | null
    showModal: boolean
    isUnknown: boolean
    isLatest: boolean
    /** 【v89】远程 JSON 的 versionCode，用数字比较版本（versionName 恒定 1.9.4） */
    remoteCode: number | null
    /** 【v113】本次检查走的更新通道：stable 正式版 / beta 测试版。下载时透传，避免竞态 */
    channel: 'stable' | 'beta'
    /** 【v115】本次要下载的版本命中哪个标签前缀（测试通道收到正式版时为 stable）；下载 URL 跟着它走 */
    downloadChannel: 'stable' | 'beta'
    /** 【v115】下载失败的原因（弹窗显示用）；空串表示没有 */
    errorMessage: string
    reCheck: boolean
    status: LX.UpdateStatus
  }
  ignoreVersion: string | null
  progress: ProgressInfo
}

const state: InitState = {
  showModal: false,
  versionInfo: {
    version,
    newVersion: null,
    showModal: false,
    reCheck: false,
    isUnknown: false,
    isLatest: false,
    remoteCode: null,
    channel: 'stable',
    downloadChannel: 'stable',
    errorMessage: '',
    status: 'checking',
  },
  ignoreVersion: null,
  progress: {
    total: 0,
    current: 0,
  },
}


export default state
