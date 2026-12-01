import VoiceCarSwitch from './VoiceCarSwitch'

/**
 * 【v73】星途语音控制开关：独立于语音搜歌，只响应播放控制类指令
 * （暂停/继续/下一首/上一首/换一个版本），与搜歌共用同一服务与授权。
 */
export default () => (
  <VoiceCarSwitch
    settingKey="common.voiceControlCar"
    labelKey="setting_basic_voice_control_car"
    descKey="setting_basic_voice_control_car_desc" />
)
