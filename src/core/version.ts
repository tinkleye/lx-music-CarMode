import { downloadNewVersion, getVersionInfo, cleanupStaleApk, updateApp } from '@/utils/version'
import versionActions from '@/store/version/action'
import versionState, { type InitState } from '@/store/version/state'
import { getIgnoreVersion, saveIgnoreVersion } from '@/utils/data'
import { showVersionModal } from '@/navigation'
import { Navigation } from 'react-native-navigation'

export const showModal = () => {
  if (versionState.showModal) return
  versionActions.setVisibleModal(true)
  showVersionModal()
}

export const hideModal = (componentId: string) => {
  if (!versionState.showModal) return
  versionActions.setVisibleModal(false)
  void Navigation.dismissOverlay(componentId)
}

export const checkUpdate = async() => {
  versionActions.setVersionInfo({ status: 'checking' })
  // 【v97】顺手清理缓存里「已经是当前版本或更旧」的安装包（不删刚下好待装的新包）
  void cleanupStaleApk()
  let versionInfo: InitState['versionInfo'] = { ...versionState.versionInfo }
  versionInfo.errorDetail = ''
  try {
    const { version, versionCode: remoteCode, desc, history } = await getVersionInfo()
    versionInfo.newVersion = {
      version,
      desc,
      history,
    }
    // 【v89】versionName 永远是 1.9.4，字符串比不出 v88/v89；
    // JSON 里的 versionCode（98）才是真正的版本号，用数字比较。
    versionInfo.remoteCode = typeof remoteCode == 'number' ? remoteCode : null
  } catch (err) {
    versionInfo.newVersion = {
      version: '0.0.0',
      desc: '',
      history: [],
    }
    versionInfo.remoteCode = null
  }
  // const versionInfo = {
  //   version: '1.9.0',
  //   desc: '- 更新xxx\n- 修复xxx123的萨达修复xxx123的萨达修复xxx123的萨达修复xxx123的萨达修复xxx123的萨达',
  //   history: [{ version: '1.8.0', desc: '- 更新xxx22\n- 修复xxx22' }, { version: '1.7.0', desc: '- 更新xxx22\n- 修复xxx22' }],
  // }
  if (versionInfo.newVersion.version == '0.0.0') {
    versionInfo.isUnknown = true
    versionInfo.status = 'error'
  } else {
    versionInfo.status = 'idle'
    versionInfo.isUnknown = false
    // 【v92】远程 JSON 必须带 versionCode：只靠 versionName（恒 1.9.4）比不出新旧。
    // 缺 versionCode 时判 unknown，不再走「1.9.4 vs 1.9.4.100 永远为旧」的字符串比较。
    const localCode = Number(process.versions.appCode)
    if (versionInfo.remoteCode != null && !Number.isNaN(localCode)) {
      versionInfo.isLatest = localCode >= versionInfo.remoteCode
    } else {
      versionInfo.isUnknown = true
      versionInfo.status = 'error'
    }
  }

  versionActions.setVersionInfo(versionInfo)

  if (!versionInfo.isLatest) {
    // 【v89】检测失败静默：车机网络差，每 7 天弹一次「无法检查更新」纯噪音；
    // 更新是锦上添花，群友照样能在群文件拿到包。
    if (versionInfo.isUnknown) return
    if (versionInfo.newVersion.version != await getIgnoreVersion()) showModal()
  }
  // console.log(compareVer(process.versions.app, versionInfo.version))
  // console.log(process.versions.app, versionInfo.version)
}

export const downloadUpdate = () => {
  const remoteCode = versionState.versionInfo.remoteCode
  // 【v92】下载 URL 按 versionCode 拼 car-v{code}，没有 versionCode 就不下载
  if (remoteCode == null) {
    versionActions.setVersionInfo({ status: 'error' })
    return
  }
  versionActions.setVersionInfo({ status: 'downloading' })
  versionActions.setProgress({ total: 0, current: 0 })

  downloadNewVersion(remoteCode, (total: number, current: number) => {
    versionActions.setProgress({ total, current })
  }).then(() => {
    versionActions.setVersionInfo({ status: 'downloaded', errorDetail: '' })
  }).catch((err: Error) => {
    // 【v97】把校验失败的具体证据（期望/实际 versionCode、字节数、URL）带进弹窗，
    // 否则「下到的不是新版」依旧只能靠猜。
    versionActions.setVersionInfo({ status: 'error', errorDetail: err?.message ?? '' })
  })
}

/**
 * 【v97】安装已下载的包，并把状态复位。
 * 不复位的话弹窗会停在 'downloaded'，同一进程里再点一次「更新」会把同一个包反复送进安装器
 * （v96「提示 105、装成 104」的现场就很容易被这样误触发）。
 */
export const installUpdate = () => {
  updateApp().then(() => {
    versionActions.setVersionInfo({ status: 'idle' })
  }).catch((err: Error) => {
    versionActions.setVersionInfo({ status: 'error', errorDetail: err?.message ?? '' })
  })
}


export const setIgnoreVersion = (version: InitState['ignoreVersion']) => {
  versionActions.setIgnoreVersion(version)
  saveIgnoreVersion(version)
}
