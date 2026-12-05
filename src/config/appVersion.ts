import { version, versionCode } from '../../package.json'

/**
 * 【v93】应用内统一显示的完整版本号：版本名 + versionCode（如 1.9.4.102）。
 *
 * 只能用于「显示」，不要拿去替换 process.versions.app：
 * 内置源签名（src/utils/request.js 的 `process.versions.app.split('.')` 补零拼接）
 * 要求版本名严格三段，改成四段会让 parseInt 结果变化 → 内置源搜索/取址全部失效。
 * 同理 package.json 的 version 必须保持三段，版本推进只改 versionCode。
 */
export const appVersionFull = versionCode ? `${version}.${versionCode}` : version
