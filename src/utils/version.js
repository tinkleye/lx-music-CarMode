import { httpGet } from '@/utils/request'
import { downloadFile, stopDownload, temporaryDirectoryPath } from '@/utils/fs'
import { getSupportedAbis, installApk } from '@/utils/nativeModules/utils'
import { APP_PROVIDER_NAME } from '@/config/constant'

const abis = [
  'arm64-v8a',
  'armeabi-v7a',
  'x86_64',
  'x86',
  'universal',
]

// 【v89】更新源定向到车机改造版自己的仓库（2026-12-04）：
// 原 8 个源全部指向上游 lyswhut，上游一发新版就会提示群友下载官方原版（签名不同装不上）。
// 三个镜像都指向同一个 car-version.json，任一可达即可；只保留 direct 类型（npm/gitee 上游源不再用）。
// 【修正点2】单源风险：车机国内访问 raw.githubusercontent 常不通，保留 3 个镜像兜底。
// 【2026-12-04】仓库已从 lx-music-mobile 改名为 lx-music-CarMode（GitHub 旧名会重定向，
// 但直接用新名避免 CDN 缓存/镜像对重定向的处理差异）
const CAR_REPO = 'tinkleye/lx-music-CarMode'
const address = [
  [`https://raw.githubusercontent.com/${CAR_REPO}/master/publish/car-version.json`, 'direct'],
  [`https://cdn.jsdelivr.net/gh/${CAR_REPO}@master/publish/car-version.json`, 'direct'],
  [`https://gcore.jsdelivr.net/gh/${CAR_REPO}@master/publish/car-version.json`, 'direct'],
]


// 【v89】车机网络差：单源 4s 超时、不重试，靠上面的多镜像兜底；
// 原来是 10s×3 次 = 单源 30s，三个镜像串行最坏 90s，首屏会被拖死。
const request = async(url) => {
  return new Promise((resolve, reject) => {
    httpGet(url, {
      timeout: 4000,
    }, (err, resp, body) => {
      if (err || resp.statusCode != 200) {
        reject(err || new Error(resp.statusMessage || resp.statusCode))
      } else resolve(body)
    })
  })
}

const getDirectInfo = async(url) => {
  return request(url).then(info => {
    if (info.version == null) throw new Error('failed')
    // 【v89】把 versionCode 透传给 core/version 做数字比较（versionName 永远 1.9.4，字符串比不出 v89）
    return info
  })
}

const getNpmPkgInfo = async(url) => {
  return request(url).then(json => {
    if (!json.versionInfo) throw new Error('failed')
    const info = JSON.parse(json.versionInfo)
    if (info.version == null) throw new Error('failed')
    return info
  })
}

export const getVersionInfo = async(index = 0) => {
  const [url, source] = address[index]
  let promise
  switch (source) {
    case 'direct':
      promise = getDirectInfo(url)
      break
    case 'npm':
      promise = getNpmPkgInfo(url)
      break
  }

  return promise.catch(async(err) => {
    index++
    if (index >= address.length) throw err
    return getVersionInfo(index)
  })
}

const getTargetAbi = async() => {
  const supportedAbis = await getSupportedAbis()
  for (const abi of abis) {
    if (supportedAbis.includes(abi)) return abi
  }
  return abis[abis.length - 1]
}
let downloadJobId = null
const noop = (total, download) => {}
let apkSavePath

export const downloadNewVersion = async(version, onDownload = noop) => {
  const abi = await getTargetAbi()
  // 【v89 修正点1】固定 tag car-latest + 固定文件名 lx-music-car-${abi}.apk。
  // 原先用 v${version} 拼路径，version 是 1.9.4.98 四段而 CI 产物名只带 versionName 1.9.4，
  // 永远对不上；固定文件名后大版本号怎么变都不影响 URL（version 参数保留兼容调用方）。
  const url = `https://github.com/${CAR_REPO}/releases/download/car-latest/lx-music-car-${abi}.apk`
  let savePath = temporaryDirectoryPath + '/lx-music-car.apk'

  if (downloadJobId) stopDownload(downloadJobId)

  const { jobId, promise } = downloadFile(url, savePath, {
    progressInterval: 500,
    connectionTimeout: 20000,
    readTimeout: 30000,
    begin({ statusCode, contentLength }) {
      onDownload(contentLength, 0)
      // switch (statusCode) {
      //   case 200:
      //   case 206:
      //     break
      //   default:
      //     onDownload(null, contentLength, 0)
      //     break
      // }
    },
    progress({ contentLength, bytesWritten }) {
      onDownload(contentLength, bytesWritten)
    },
  })
  downloadJobId = jobId
  return promise.then(() => {
    apkSavePath = savePath
    return updateApp()
  })
}

export const updateApp = async() => {
  if (!apkSavePath) throw new Error('apk Save Path is null')
  await installApk(apkSavePath, APP_PROVIDER_NAME)
}
