import { httpGet } from '@/utils/request'
import { downloadFile, stopDownload, temporaryDirectoryPath, existsFile, unlink } from '@/utils/fs'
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
// 【v92】CI 只产出 arm64-v8a / armeabi-v7a / universal 三种包，
// x86/x86_64 设备回落到 universal，避免拼出不存在的 URL 直接 404。
const normalizeAbi = (abi) => abi == 'arm64-v8a' || abi == 'armeabi-v7a' ? abi : 'universal'

let downloadJobId = null
const noop = (total, download) => {}
// 【v92】固定落盘路径：不再放模块变量，app 重启后 updateApp 也能找到文件
const APK_SAVE_PATH = temporaryDirectoryPath + '/lx-music-car.apk'

export const downloadNewVersion = async(versionCode, onDownload = noop) => {
  if (typeof versionCode != 'number' || !Number.isFinite(versionCode)) throw new Error('invalid versionCode')
  const abi = normalizeAbi(await getTargetAbi())
  // 【v92】一版一 tag：URL 随 versionCode 变化，彻底绕开固定 URL 的 CDN 缓存串版。
  // 旧方案固定 car-latest + 固定文件名，车机网络缓存了上一版文件，导致「提示新版本、装回旧包」。
  const url = `https://github.com/${CAR_REPO}/releases/download/car-v${versionCode}/lx-music-car-${abi}.apk`
  // 【v94】留下诊断日志：v93 出现「提示更新却装不上」，根源是下载到了 versionCode 偏低的 universal 包，
  // 而当时没有任何地方能看出下的是哪个包。以后看这一行即可判断是否走错 ABI。
  console.log(`[update] versionCode=${versionCode} abi=${abi} url=${url}`)

  if (downloadJobId) {
    stopDownload(downloadJobId)
    downloadJobId = null
  }
  // 【v92】下载前清掉残留包：RNFS 遇到非 2xx 不抛错，旧文件留着会被 updateApp 误装
  try {
    if (await existsFile(APK_SAVE_PATH)) await unlink(APK_SAVE_PATH)
  } catch (err) {}

  const { jobId, promise } = downloadFile(url, APK_SAVE_PATH, {
    progressInterval: 500,
    connectionTimeout: 20000,
    readTimeout: 30000,
    begin({ statusCode, contentLength }) {
      onDownload(contentLength, 0)
    },
    progress({ contentLength, bytesWritten }) {
      onDownload(contentLength, bytesWritten)
    },
  })
  downloadJobId = jobId

  try {
    const res = await promise
    // 【v92】必须自己校验状态码和写入字节数：404/403 时 RNFS 也会 resolve
    if (res.statusCode != 200 || !(res.bytesWritten > 0)) {
      throw new Error(`download failed: status=${res.statusCode} bytes=${res.bytesWritten}`)
    }
    console.log(`[update] downloaded abi=${abi} status=${res.statusCode} bytes=${res.bytesWritten}`)
  } catch (err) {
    try {
      if (await existsFile(APK_SAVE_PATH)) await unlink(APK_SAVE_PATH)
    } catch (e) {}
    throw err
  } finally {
    downloadJobId = null
  }
  // 【v92】下载完不再自动安装，由版本弹窗的按钮触发 updateApp（避免一次下载弹两次安装器）
}

export const updateApp = async() => {
  if (!await existsFile(APK_SAVE_PATH)) throw new Error('apk file not found')
  await installApk(APK_SAVE_PATH, APP_PROVIDER_NAME)
}
