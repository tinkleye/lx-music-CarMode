import { httpGet } from '@/utils/request'
import { downloadFile, stopDownload, temporaryDirectoryPath, existsFile, unlink } from '@/utils/fs'
import { getSupportedAbis, installApk, getApkVersionCode } from '@/utils/nativeModules/utils'
import { APP_PROVIDER_NAME, APP_PACKAGE_NAME } from '@/config/constant'
import settingState from '@/store/setting/state'
import { version as appBaseVersion } from '../../package.json'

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

/**
 * 【v113】双通道发布：稳定版 / 测试版
 * - 稳定版只认 car-v{code} 标签，测试版只认 car-beta-v{code} 标签。
 * - 群友的客户端（稳定通道）正则只匹配 ^car-v(\d+)$，天然不会匹配 car-beta-v*，
 *   所以测试版发多少个 Release，群友都收不到提示——不用给群友发新版本，零风险。
 * - 版本号共用一条递增序列：测试版 N 通过后，把同一个包再打一个 car-vN 标签即转正。
 *   转正后测试版客户端本地 code 已是 N，稳定通道也是 N，不会重复提示；群友则从旧版一次跳到 N。
 */
const CHANNEL_CONFIG = {
  stable: {
    jsonName: 'car-version.json',
    tagRe: /^car-v(\d+)$/,
    tagPrefix: 'car-v',
  },
  beta: {
    jsonName: 'car-beta-version.json',
    tagRe: /^car-beta-v(\d+)$/,
    tagPrefix: 'car-beta-v',
  },
}

// 通道从设置读取，默认稳定版。放在 version.js 内部读，core 层调用签名无需改动。
const getChannel = () => settingState?.setting?.['common.betaChannel'] ? 'beta' : 'stable'
const getChannelConfig = () => CHANNEL_CONFIG[getChannel()]

// 按通道拼三个镜像的 JSON 地址
const buildAddress = (jsonName) => [
  [`https://raw.githubusercontent.com/${CAR_REPO}/master/publish/${jsonName}`, 'direct'],
  [`https://cdn.jsdelivr.net/gh/${CAR_REPO}@master/publish/${jsonName}`, 'direct'],
  [`https://gcore.jsdelivr.net/gh/${CAR_REPO}@master/publish/${jsonName}`, 'direct'],
]

// 【v97】权威版本号来源：GitHub Releases API。
// car-version.json 走 CDN，会被缓存成旧版（v96 就是「弹窗说 105、下到 104」的直接土壤）。
// tag 天然是 car-v{versionCode}，API 返回的 tag 列表不经过前端缓存，且顺带给出资产字节数，
// 可以拿去校验下载完整性。API 限流/不可达时再退回 JSON（旧路径仍在，只是降级为说明文本）。
// 【v113】per_page 从 10 提到 100：测试版发版频繁，10 条可能全是 beta tag，把稳定版 tag 挤出列表。
const RELEASE_API = `https://api.github.com/repos/${CAR_REPO}/releases?per_page=100`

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
const getJsonInfo = async(addresses, index = 0) => {
  const [url, source] = addresses[index]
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
    if (index >= addresses.length) throw err
    return getJsonInfo(addresses, index)
  })
}

/**
 * 【v97】从 GitHub Releases 列表里取最大的 car-v{code}。
 * 只用 tag 名做判据，不信任 created_at（补发旧 tag 时 latest 会指错）。
 * 【v113】按通道换 tag 正则：稳定版只认 car-v*，测试版只认 car-beta-v*，互不串台。
 */
const getReleaseInfo = async(channelConfig) => {
  return request(RELEASE_API).then(list => {
    if (!Array.isArray(list)) throw new Error('failed')
    let best = null
    for (const rel of list) {
      const m = channelConfig.tagRe.exec(rel && rel.tag_name ? rel.tag_name : '')
      if (!m) continue
      const code = Number(m[1])
      if (!Number.isFinite(code)) continue
      if (!best || code > best.code) best = { code, rel }
    }
    if (!best) throw new Error('no matching tag')
    return {
      code: best.code,
      desc: typeof best.rel.body == 'string' ? best.rel.body : '',
    }
  })
}

export const getVersionInfo = async() => {
  const channel = getChannel()
  const channelConfig = CHANNEL_CONFIG[channel]
  const [jsonInfo, apiInfo] = await Promise.all([
    getJsonInfo(buildAddress(channelConfig.jsonName)).catch(() => null),
    getReleaseInfo(channelConfig).catch(() => null),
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

  return { version, versionCode: remoteCode, desc, history, channel }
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
const APK_SAVE_PATH = temporaryDirectoryPath + '/lx-music-car.apk'

/**
 * 下载新版并直接拉起系统安装器（与上游一致的单一动作）。
 *
 * 【v109】v89~v99 把"下载"和"安装"拆成了两步状态机（downloading → downloaded → 用户再点
 * 一次 → installUpdate），本意是避免一次下载弹两次安装器，实际引入了新问题：
 * 两次点击之间隔着"进程可能被系统杀掉"的窗口（v99 实测安装权限变更会杀进程），
 * 缓存包与内存状态会不一致，最终出现"提示升级 108、安装器却说已安装 107"。
 * 现在恢复上游做法：校验通过就在同一个调用里安装，不再有中间状态。
 *
 * 校验只保三条（证据进错误信息，够定位就停）：
 * 1. 状态码 200 且写入字节数 > 0（RNFS 遇到 404/403 也会 resolve）；
 * 2. 包内 versionCode == versionCode*1000 + abi 偏移；
 * 3. 包名 == 本应用。
 *
 * 【v113】channel 由调用方从检查结果透传，避免「检查时是稳定通道、点击下载时已切到测试通道」
 * 的竞态导致拼出不存在的 URL。默认 stable 保持向后兼容。
 */
export const downloadNewVersion = async(versionCode, onDownload = noop, channel = 'stable') => {
  if (typeof versionCode != 'number' || !Number.isFinite(versionCode)) throw new Error('invalid versionCode')
  const abi = normalizeAbi(await getTargetAbi())
  const tagPrefix = (CHANNEL_CONFIG[channel] ?? CHANNEL_CONFIG.stable).tagPrefix
  // 【v92】一版一 tag：URL 随 versionCode 变化，彻底绕开固定 URL 的 CDN 缓存串版。
  // 【v113】测试版 tag 前缀为 car-beta-v，稳定版为 car-v。
  const url = `https://github.com/${CAR_REPO}/releases/download/${tagPrefix}${versionCode}/lx-music-car-${abi}.apk`
  console.log(`[update] channel=${channel} versionCode=${versionCode} abi=${abi} url=${url}`)
  // 该 abi 包在 manifest 里的真实 versionCode（gradle 放大 1000 倍再加 abi 偏移）
  const expectedCode = versionCode * 1000 + (ABI_BITS[abi] ?? 0)

  if (downloadJobId) {
    stopDownload(downloadJobId)
    downloadJobId = null
  }
  // 下载前清掉残留包：RNFS 遇到非 2xx 不抛错，旧文件留着会被误当成本次下载结果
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
    if (res.statusCode != 200 || !(res.bytesWritten > 0)) {
      throw new Error(`下载失败 status=${res.statusCode} bytes=${res.bytesWritten}`)
    }
    const apk = await getApkVersionCode(APK_SAVE_PATH)
    if (apk == null) throw new Error('下载内容不是合法 APK')
    if (apk.versionCode !== expectedCode || apk.packageName !== APP_PACKAGE_NAME) {
      throw new Error(`安装包不符 期望 ${expectedCode}/${APP_PACKAGE_NAME} 实际 ${apk.versionCode}/${apk.packageName}`)
    }
    console.log(`[update] verified versionCode=${apk.versionCode} package=${apk.packageName}`)
  } catch (err) {
    // 只有"下载/校验没过"才删包；安装失败要留着，用户可以再点一次
    try {
      if (await existsFile(APK_SAVE_PATH)) await unlink(APK_SAVE_PATH)
    } catch (e) {}
    throw err
  } finally {
    downloadJobId = null
  }

  await updateApp()
}

export const updateApp = async() => {
  if (!await existsFile(APK_SAVE_PATH)) throw new Error('apk file not found')
  await installApk(APK_SAVE_PATH, APP_PROVIDER_NAME)
}
