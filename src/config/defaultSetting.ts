const defaultSetting: LX.AppSetting = {
  // 【v72】2.1 → 2.2：让「强制关音频卸载」的迁移只在老配置升级时跑一次
  // （同上游 1.9.4 修复：2.1 时该迁移每次启动都会执行，用户手动开的卸载会被关回）
  version: '2.2',
  // 【v42】跟随系统亮、暗模式切换主题：新安装默认开启
  'common.isAutoTheme': true,
  'common.langId': null,
  'common.apiSource': '',
  'common.sourceNameType': 'alias',
  'common.shareType': 'system',
  'common.isAgreePact': false,
  'common.autoHidePlayBar': true,
  'common.drawerLayoutPosition': 'left',
  // 【v99】竖屏首页横向滚动默认关（可手动开）
  'common.homePageScroll': false,
  'common.allowProgressBarSeek': true,
  // 【v91】新装默认：显示返回桌面按钮，不显示退出应用按钮
  'common.showBackBtn': true,
  'common.showExitBtn': false,
  'common.useSystemFileSelector': true,
  'common.alwaysKeepStatusbarHeight': false,
  // 【改造】启动时自动检查自定义源更新
  'common.autoUpdateUserApi': true,
  // 【v91】新装默认启动后打开驾驶舱
  'common.openDriveHome': true,
  // 【v72】星途语音搜歌：监听车机语音识别日志，说"播放xxx"直接搜歌播放（默认关）
  'common.voiceSearchCar': false,
  'common.voiceControlCar': false,
  // 【v113】更新通道：默认正式版，测试版需连点版本号解锁
  'common.betaChannel': false,
  // 【v73 C4】合并优质源模式：off（默认，行为同旧版）/ merged（按平台映射走合并源）
  'source.mergeMode': 'off',

  'player.startupAutoPlay': false,
  'player.startupPushPlayDetailScreen': false,
  'player.togglePlayMethod': 'listLoop',
  // 【v114】新装默认 320k（老用户设置整份落盘，已存的 128k 不受影响）
  'player.playQuality': '320k',
  'player.isSavePlayTime': false,
  'player.volume': 1,
  'player.playbackRate': 1,
  'player.cacheSize': '1024',
  'player.timeoutExit': '',
  'player.timeoutExitPlayed': true,
  'player.isAutoCleanPlayedList': false,
  'player.isHandleAudioFocus': true,
  'player.isEnableAudioOffload': false,
  'player.isShowLyricTranslation': false,
  'player.isShowLyricRoma': false,
  'player.isShowNotificationImage': true,
  'player.isS2t': false,
  // 【v91】新装默认显示蓝牙歌词
  'player.isShowBluetoothLyric': true,
  'player.isShowBluetoothFullLyric': false,

  // 'playDetail.isZoomActiveLrc': false,
  // 'playDetail.isShowLyricProgressSetting': false,
  'playDetail.style.align': 'left',
  'playDetail.vertical.style.lrcFontSize': 210,
  // 【v99】车机横屏歌词字号默认 400（渲染侧 /10 = 40pt）；竖屏保持 210
  'playDetail.horizontal.style.lrcFontSize': 400,
  'playDetail.isShowLyricProgressSetting': false,

  'desktopLyric.enable': false,
  'desktopLyric.isLock': false,
  'desktopLyric.width': 100,
  'desktopLyric.maxLineNum': 5,
  'desktopLyric.isSingleLine': false,
  'desktopLyric.showToggleAnima': true,
  'desktopLyric.position.x': 0,
  'desktopLyric.position.y': 0,
  'desktopLyric.textPosition.x': 'left',
  'desktopLyric.textPosition.y': 'top',
  'desktopLyric.style.fontSize': 180,
  'desktopLyric.style.opacity': 100,
  'desktopLyric.style.lyricUnplayColor': 'rgba(255, 255, 255, 1)',
  'desktopLyric.style.lyricPlayedColor': 'rgba(7, 197, 86, 1)',
  'desktopLyric.style.lyricShadowColor': 'rgba(0, 0, 0, 0.6)',

  // 【v91】新装默认显示热门/历史搜索
  'search.isShowHotSearch': true,
  'search.isShowHistorySearch': true,

  // 【v91】新装默认点击列表即播放
  'list.isClickPlayList': true,
  'list.isShowSource': true,
  'list.isShowAlbumName': false,
  'list.isShowInterval': true,
  'list.isSaveScrollLocation': true,
  'list.addMusicLocationType': 'top',
  // 【v42】打开歌单时自动起播：off / first / random
  // 【v93】新装默认从第一首开始；同时取消「车机模式下 off 兜底成 random」，
  // 让用户主动选「关闭」就是真的不自动播（语义一致，不再悄悄改用户选择）
  'list.isAutoPlayOnOpen': 'first',

  'download.fileName': '歌名 - 歌手',
  // 【v43】下载目录（空=自动）/ 默认音质（空=跟随播放音质）/ 内嵌标签 / 附加文件
  'download.dir': '',
  'download.quality': '',
  'download.isEmbedCover': false,
  'download.isEmbedLyric': false,
  'download.isSaveLrc': false,
  'download.isSaveCover': false,

  'sync.enable': false,

  // 'theme.id': 'blue_plus',
  'theme.id': 'black',
  'theme.lightId': 'green',
  'theme.darkId': 'black',
  // 【v42】隐藏黑色主题背景、动态背景：新安装默认开启
  'theme.hideBgDark': true,
  'theme.dynamicBg': true,
  'theme.fontShadow': false,

  // 【v42】下载外壳设置项
  'download.isAskQuality': false,
  'download.concurrency': 3,
  'download.isAutoToggleSource': true,

  // 【v42】歌曲漫游
  'roam.mode': 'balanced',
  'roam.excludedLists': [],
  // 【v110】漫游场景：空数组 = 自动识别（按歌单名/播放历史猜）
  'roam.scenes': [],
  // 【v110】自动识别场景：关掉后不选场景 = 完全按六档模式（v109 行为）
  'roam.autoScene': true,
}


// 使用新年皮肤
if (new Date().getMonth() < 2) {
  defaultSetting['theme.id'] = 'happy_new_year'
  defaultSetting['desktopLyric.style.lyricPlayedColor'] = 'rgba(255, 18, 34, 1)'
}

export default defaultSetting
