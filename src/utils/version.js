import { httpGet } from '@/utils/request'
import { downloadFile, stopDownload, temporaryDirectoryPath, existsFile, unlink } from '@/utils/fs'
import { getSupportedAbis, installApk, getApkVersionCode } from '@/utils/nativeModules/utils'
import { APP_PROVIDER_NAME, APP_PACKAGE_NAME } from '@/config/constant'
import { version as appBaseVersion } from '../../../package.json'

const abis = [
  'arm64-v8a',
  'armeabi-v7a',
  'x86_64',
  'x86',
  'universal',
]

// gradle 里 versionCodes = [armeabi-v7a:1, x86:2, arm64-v8a:3, x86_64:4]，universal 只乘 1000 不加偏移
const ABI_BITS = {
  'armeabi-v7a': 1,
  'x86': 2,
  'arm64-v8a': 3,
  'x86_64': 4,
  'universal': 0,
}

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

// 【v97】权威版本号来源：GitHub Releases API。
// car-version.json 走 CDN，会被缓存成旧版（v96 就是「弹窗说 105、下到 104」的直接土壤）。
// tag 天然是 car-v{versionCode}，API 返回的 tag 列表不经过前端缓存，且顺带给出资产字节数，
// 可以拿去校验下载完整性。API 限流/不可达时再退回 JSON（旧路径仍在，只是降级为说明文本）。
const RELEASE_API = `https://api.github.com/repos/${CAR_REPO}/releases?per_page=10`
const TAG_RE = /^car-v(\d+)$/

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

/** 逐个镜像尝试 car-version.json（说明文本 + 历史版本） */
const getJsonInfo = async(index = 0) => {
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
    return getJsonInfo(index)
  })
}

/**
 * 【v97】从 GitHub Releases 列表里取最大的 car-v{code}，同时收集该 release 的资产字节数。
 * 只用 tag 名做判据，不信任 created_at（补发旧 tag 时 latest 会指错）。
 */
const getReleaseInfo = async() => {
  return request(RELEASE_API).then(list => {
    if (!Array.isArray(list)) throw new Error('failed')
    let best = null
    for (const rel of list) {
      const m = TAG_RE.exec(rel && rel.tag_name ? rel.tag_name : '')
      if (!m) continue
      const code = Number(m[1])
      if (!Number.isFinite(code)) continue
      if (!best || code > best.code) best = { code, rel }
    }
    if (!best) throw new Error('no car-v tag')
    const assets = {}
    for (const asset of best.rel.assets || []) {
      if (asset && typeof asset.name == 'string' && typeof asset.size == 'number') assets[asset.name] = asset.size
    }
    return {
      code: best.code,
      assets,
      desc: typeof best.rel.body == 'string' ? best.rel.body : '',
    }
  })
}

/** 下载时用于校验的资产字节数（键=文件名），由 getVersionInfo 填充；拿不到就是 null */
let assetSizes = null

export const getVersionInfo = async() => {
  const [jsonInfo, apiInfo] = await Promise.all([
    getJsonInfo().catch(() => null),
    getReleaseInfo().catch(() => null),
  ])
  if (!jsonInfo && !apiInfo) throw new Error('failed')

  const jsonCode = jsonInfo && typeof jsonInfo.versionCode == 'number' ? jsonInfo.versionCode : null
  // 【v97】版本号以 API 为准（它代表「资产真的存在」的那个 tag）；
  // API 不可达时才退回 JSON 的 versionCode。
  const remoteCode = apiInfo ? apiInfo.code : jsonCode
  if (!Number.isFinite(remoteCode)) throw new Error('failed')

  // 展示用版本号：JSON 与权威 code 一致时用 JSON 里人工写的四段号，
  // 否则自己按本地三段版本名拼（避免显示旧版本的说明却下载新包）。
  const version = jsonCode === remoteCode && jsonInfo.version
    ? jsonInfo.version
    : `${appBaseVersion}.${remoteCode}`
  const desc = jsonCode === remoteCode && jsonInfo.desc
    ? jsonInfo.desc
    : (apiInfo && apiInfo.desc ? apiInfo.desc : '')
  const history = jsonInfo && Array.isArray(jsonInfo.history) ? jsonInfo.history : []

  assetSizes = apiInfo ? apiInfo.assets : null
  return { version, versionCode: remoteCode, desc, history }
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

/**
 * 【v97】下载失败时给用户看的证据串。
 * 只写结论不写证据，就无法区分「网络没下到」「下到了别的东西」「下的是旧包」——
 * v96 那次「提示 105、装成 104」就卡在这里，只能靠事后猜。
 */
const buildDetail = ({ expectedCode, actualCode, bytesWritten, expectedSize, extra }) => {
  const lines = []
  if (expectedCode != null) lines.push(`期望 versionCode: ${expectedCode}`)
  if (actualCode != null) lines.push(`实际 versionCode: ${actualCode}`)
  if (bytesWritten != null) {
    lines.push(`下载字节数: ${bytesWritten}${expectedSize != null ? ` / ${expectedSize}` : ''}`)
  }
  if (extra) lines.push(extra)
  return lines.join('\n')
}

export const downloadNewVersion = async(versionCode, onDownload = noop) => {
  if (typeof versionCode != 'number' || !Number.isFinite(versionCode)) throw new Error('invalid versionCode')
  const abi = normalizeAbi(await getTargetAbi())
  // 【v92】一版一 tag：URL 随 versionCode 变化，彻底绕开固定 URL 的 CDN 缓存串版。
  // 旧方案固定 car-latest + 固定文件名，车机网络缓存了上一版文件，导致「提示新版本、装回旧包」。
  const url = `https://github.com/${CAR_REPO}/releases/download/car-v${versionCode}/lx-music-car-${abi}.apk`
  // 【v94】留下诊断日志：v93 出现「提示更新却装不上」，根源是下载到了 versionCode 偏低的 universal 包，
  // 而当时没有任何地方能看出下的是哪个包。以后看这一行即可判断是否走错 ABI。
  console.log(`[update] versionCode=${versionCode} abi=${abi} url=${url}`)
  // 【v97】该 abi 包在 manifest 里的真实 versionCode（gradle 放大了 1000 倍再加 abi 偏移）
  const expectedCode = versionCode * 1000 + (ABI_BITS[abi] ?? 0)
  const expectedSize = assetSizes ? assetSizes[`lx-music-car-${abi}.apk`] : null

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

  // 失败一律删包再抛，错误信息里带上证据
  const fail = async(detail) => {
    try {
      if (await existsFile(APK_SAVE_PATH)) await unlink(APK_SAVE_PATH)
    } catch (e) {}
    throw new Error(detail)
  }

  try {
    const res = await promise
    // 【v92】必须自己校验状态码和写入字节数：404/403 时 RNFS 也会 resolve
    if (res.statusCode != 200 || !(res.bytesWritten > 0)) {
      await fail(buildDetail({
        bytesWritten: res.bytesWritten,
        expectedSize,
        extra: `status=${res.statusCode}\n${url}`,
      }))
    }
    // 【v97 第一道】字节数与 release 资产不一致 → 内容不可能是完整包（拦住被中间层替换成网页的情况）
    if (expectedSize != null && res.bytesWritten !== expectedSize) {
      await fail(buildDetail({
        expectedCode,
        bytesWritten: res.bytesWritten,
        expectedSize,
        extra: `字节数与资产不符\n${url}`,
      }))
    }
    console.log(`[update] downloaded abi=${abi} status=${res.statusCode} bytes=${res.bytesWritten}`)

    // 【v97 第二道】直接读包内 versionCode / 包名：不合法 APK 返回 null，
    // 版本号不符（旧包、错 abi、别的应用）一律删包中止。
    const apk = await getApkVersionCode(APK_SAVE_PATH)
    if (apk == null) {
      await fail(buildDetail({
        expectedCode,
        bytesWritten: res.bytesWritten,
        expectedSize,
        extra: `下载内容不是合法 APK\n${url}`,
      }))
    }
    if (apk.versionCode !== expectedCode || apk.packageName !== APP_PACKAGE_NAME) {
      await fail(buildDetail({
        expectedCode,
        actualCode: apk.versionCode,
        bytesWritten: res.bytesWritten,
        expectedSize,
        extra: `包名=${apk.packageName}${apk.packageName !== APP_PACKAGE_NAME ? '（不是本应用）' : ''}\n${url}`,
      }))
    }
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

/**
 * 【v97】启动时清理缓存里的安装包：只删「已经是当前版本或更旧」的，
 * 保留用户刚下好还没装的新包。
 */
export const cleanupStaleApk = async() => {
  try {
    if (!await existsFile(APK_SAVE_PATH)) return
    const apk = await getApkVersionCode(APK_SAVE_PATH)
    const localCode = Number(process.versions.appCode)
    // 解析不出包信息 = 上次下的东西是坏的，直接删
    if (apk == null || !Number.isFinite(localCode)) {
      await unlink(APK_SAVE_PATH)
      return
    }
    if (Math.floor(apk.versionCode / 1000) <= localCode) await unlink(APK_SAVE_PATH)
  } catch (err) {}
}

export const updateApp = async() => {
  if (!await existsFile(APK_SAVE_PATH)) throw new Error('apk file not found')
  await installApk(APK_SAVE_PATH, APP_PROVIDER_NAME)
}
