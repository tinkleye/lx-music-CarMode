<p align="center"><a href="https://github.com/lyswhut/lx-music-mobile"><img width="160" src="https://github.com/lyswhut/lx-music-mobile/blob/master/doc/images/icon.png" alt="LX Music logo"></a></p>

<h1 align="center">车载音乐 · LX Music 车机改造版</h1>

<p align="center">
  <a href="https://github.com/tinkleye/lx-music-CarMode/releases"><img src="https://img.shields.io/github/v/release/tinkleye/lx-music-CarMode?label=当前版本" alt="Release"></a>
  <a href="https://github.com/tinkleye/lx-music-CarMode/releases"><img src="https://img.shields.io/github/downloads/tinkleye/lx-music-CarMode/total?label=下载量" alt="Downloads"></a>
  <a href="https://github.com/tinkleye/lx-music-CarMode/actions/workflows/fullscreen-build.yml"><img src="https://github.com/tinkleye/lx-music-CarMode/actions/workflows/fullscreen-build.yml/badge.svg" alt="Build"></a>
  <img src="https://img.shields.io/badge/平台-Android%205%2B-3ddc84" alt="Android">
  <img src="https://img.shields.io/badge/协议-Apache--2.0-blue" alt="License">
</p>

<p align="center"><em>为车机大屏而改：全屏沉浸 · 语音控歌 · 歌曲漫游 · 本地无损 · 双通道更新</em></p>

> [!IMPORTANT]
> 本项目是 **[lyswhut/lx-music-mobile](https://github.com/lyswhut/lx-music-mobile)** 的个人车机改造 fork，由车友交流群自用与分享，**与原作者无关**。
> 原版的代码、功能与协议版权归原作者所有，本项目只在原版之上做车机场景改造，并完整保留原作者的贡献与协议。
> 本项目**不提供、不分发任何音乐资源**，歌曲来自使用者自行配置的音源，请尊重版权、支持正版。

## 这是什么

原版 LX Music 在车机上用，有几个绕不开的痛点：系统状态栏/导航栏占地方、触控目标太小、开车时没法安全操作、本地下载的歌不好找。

本版针对这些场景做了一套**可一键开关**的改造：**勾选「车机模式」进入全屏车机界面，取消勾选即恢复原版**。不改动原版的音源、账号、歌单、同步等核心能力，装包可直接覆盖原版，音源/列表/设置全部保留。

## 相对上游的主要改动

只列本仓库在原创之上新增或重做的部分（按使用频率排序）：

| 模块 | 说明 |
| --- | --- |
| **车机全屏模式** | 隐藏状态栏与导航栏、全屏沉浸布局，界面元素按车机大屏重排；一个开关控制，取消即恢复原版。 |
| **语音搜歌 / 语音控制** | 接入车机语音通道，支持语音搜歌、播放/暂停、切歌、换一批；另有免唤醒词通道。首次使用需按提示授予日志读取权限并**完全重开 app**。 |
| **歌曲漫游** | 按 8 种场景（热门/怀旧/国风/动感/欧美/日韩/舒缓/儿歌）多选推荐，自动识别口味、记住跳过与听完的行为，越用越准；离线时用已下载歌曲兜底。 |
| **本地无损播放** | 支持扫描本地音乐，含 APE / DSD 等无损格式；U 盘歌曲可用。 |
| **双通道更新** | 正式版推送所有用户，测试版只发给测试者。版本号共用一条递增序列，测试版验证通过后补打正式标签即转正。 |
| **稳定与兼容** | 固定签名，覆盖安装不丢数据；三个 ABI 分别出包（arm64-v8a / armeabi-v7a / universal），universal 版修复过低版本降级安装报错。 |

### 双通道更新怎么用

- **普通用户**：无需任何操作。默认在正式通道，只会收到经过验证的正式版。
- **测试者**：设置 → 软件更新 → 在「当前版本」那行**连点 5 次**（2 秒内）切到测试通道，即可收到每个测试包；再连点 5 次切回正式版。
- **测试通道标识**：处于测试通道时，版本弹窗会常驻显示"当前通道：测试版"。

发版规则：测试版打 `car-beta-v{code}` 标签、正式版打 `car-v{code}` 标签，版本号共用一条递增序列。

## 下载与安装

前往 [Releases](https://github.com/tinkleye/lx-music-CarMode/releases) 下载，按设备选包：

- **arm64-v8a.apk** —— 绝大多数车机 / 手机，优先选这个
- **armeabi-v7a.apk** —— 较老设备
- **universal.apk** —— 不确定架构时的兜底包

直接覆盖安装即可，音源、列表、设置都保留，语音权限沿用无需重新授权。

> 若车机的应用市场拦截"未知来源安装"，在系统设置里给本 app 勾选一次允许安装即可。

## 仓库关系

```text
lyswhut/lx-music-mobile                      原版（上游，原作者维护）
   └── tinkleye/lx-music-CarMode             本仓库：车机改造版
```

- 源码、Issue、安装包都在本仓库，默认分支 `master`
- `master` 分支构建正式版，`beta` 分支构建测试版
- 想同步上游改动：`git remote add upstream https://github.com/lyswhut/lx-music-mobile.git` 后自行 `fetch` / `merge`

## 致谢

本项目完全建立在 [lyswhut/lx-music-mobile](https://github.com/lyswhut/lx-music-mobile) 之上，感谢原作者 lyswhut 及所有上游贡献者开源出这样一个扎实、可扩展的音乐播放器。没有上游的打底，就没有这个车机改造版。上游的文档与 FAQ 依然适用：

- [LX Music 官方文档](https://lyswhut.github.io/lx-music-doc/)
- [移动版常见问题](https://lyswhut.github.io/lx-music-doc/mobile/faq/)
- [音乐播放列表机制](https://lyswhut.github.io/lx-music-doc/mobile/faq/playlist)

同时感谢车友交流群里有问题的每一位朋友。

## 协议

本项目沿用上游的 [Apache License 2.0](./LICENSE)。以下补充协议来自原版，同样适用：

- 本项目**不内置任何版权音乐资源**，歌曲来自使用者自行配置的音源；使用者应在 24 小时内清除使用过程中产生的版权数据。
- 本项目仅用于技术学习与个人设备体验，**不接受任何商业合作与捐赠**。
- 禁止在违反当地法律法规的情况下使用；音乐平台不易，请尊重版权，支持正版。
- 若你使用了本项目，即代表你接受上述协议。

完整协议原文见 [LICENSE](./LICENSE) 与上游 README；疑问可联系原作者（上游 README 末尾有联系方式）。
