import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { View } from 'react-native'

import SubTitle from '../../components/SubTitle'
import CheckBox from '@/components/common/CheckBox'
import { createStyle } from '@/utils/tools'
import { AUTO_SWITCH_KEY, setApiSource, type AutoSwitchRecord } from '@/core/apiSource'
import { getData, removeData } from '@/plugins/storage'
import { useI18n } from '@/lang'
import apiSourceInfo from '@/utils/musicSdk/api-source-info'
import { useSettingValue } from '@/store/setting/hook'
import { useStatus, useUserApiList } from '@/store/userApi'
import Button from '../../components/Button'
import UserApiEditModal, { type UserApiEditModalType } from './UserApiEditModal'
import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
// import { importUserApi, removeUserApi } from '@/core/userApi'

const apiSourceList = apiSourceInfo.map(api => ({
  id: api.id,
  name: api.name,
  disabled: api.disabled,
}))

const useActive = (id: string) => {
  const activeLangId = useSettingValue('common.apiSource')
  const isActive = useMemo(() => activeLangId == id, [activeLangId, id])
  return isActive
}

const Item = ({ id, name, desc, statusLabel, change }: {
  id: string
  name: string
  desc?: string
  statusLabel?: string
  change: (id: string) => void
}) => {
  const isActive = useActive(id)
  const theme = useTheme()
  // const [toggleCheckBox, setToggleCheckBox] = useState(false)
  return (
    <CheckBox marginBottom={5} check={isActive} onChange={() => { change(id) }} need>
      <Text style={styles.sourceLabel}>
        {name}
        {
          desc ? <Text style={styles.sourceDesc} color={theme['c-500']} size={13}>  {desc}</Text> : null
        }
        {
          statusLabel ? <Text style={styles.sourceStatus} size={13}>  {statusLabel}</Text> : null
        }
      </Text>
    </CheckBox>
  )
}

export default memo(() => {
  const t = useI18n()
  const list = useMemo(() => apiSourceList.map(s => ({
    // @ts-expect-error
    name: t(`setting_basic_source_${s.id}`) || s.name,
    id: s.id,
  })), [t])
  const setApiSourceId = useCallback((id: string) => {
    setApiSource(id)
  }, [])
  const userApiListRaw = useUserApiList()
  const apiStatus = useStatus()
  const apiSourceSetting = useSettingValue('common.apiSource')
  const userApiList = useMemo(() => {
    const getApiStatus = () => {
      let status
      if (apiStatus.status) status = t('setting_basic_source_status_success')
      else if (apiStatus.message == 'initing') status = t('setting_basic_source_status_initing')
      else status = t('setting_basic_source_status_failed')

      return status
    }
    return userApiListRaw.map(api => {
      const statusLabel = api.id == apiSourceSetting ? `[${getApiStatus()}]` : ''
      return {
        id: api.id,
        name: api.name,
        label: `${api.name}${statusLabel}`,
        desc: [/^\d/.test(api.version) ? `v${api.version}` : api.version].filter(Boolean).join(', '),
        statusLabel,
        // status: apiStatus.status,
        // message: apiStatus.message,
        // disabled: false,
      }
    })
  }, [userApiListRaw, apiStatus, apiSourceSetting, t])

  const modalRef = useRef<UserApiEditModalType>(null)
  const handleShow = () => {
    modalRef.current?.show()
  }

  const theme = useTheme()
  // 【v114】上次自动切换主源的记录：仅在记录仍指向当前主源时展示「可切回」提示
  const [autoSwitch, setAutoSwitch] = useState<AutoSwitchRecord | null>(null)
  useEffect(() => {
    let alive = true
    void getData<AutoSwitchRecord>(AUTO_SWITCH_KEY).then((rec) => {
      if (!alive || !rec?.from || !rec?.to) return
      if (rec.to != apiSourceSetting) {
        // 记录已过期（用户已换成别的源）：清掉
        void removeData(AUTO_SWITCH_KEY).catch(() => {})
        return
      }
      if (rec.from == rec.to) return
      setAutoSwitch(rec)
    }).catch(() => {})
    return () => { alive = false }
  }, [apiSourceSetting])

  const getName = useCallback((id: string) => {
    return userApiListRaw.find(api => api.id == id)?.name ?? list.find(item => item.id == id)?.name ?? id
  }, [userApiListRaw, list])

  const handleRestore = useCallback(() => {
    if (!autoSwitch) return
    setApiSource(autoSwitch.from)
    setAutoSwitch(null)
  }, [autoSwitch])

  return (
    <SubTitle title={t('setting_basic_source')}>
      {
        autoSwitch ? (
          <View style={styles.autoSwitch}>
            <Text style={styles.autoSwitchText} color={theme['c-500']} size={13}>
              {t('user_api_auto_switched_hint', { from: getName(autoSwitch.from), to: getName(autoSwitch.to) })}
            </Text>
            <View style={styles.autoSwitchBtn}>
              <Button onPress={handleRestore}>{t('user_api_auto_switched_restore')}</Button>
            </View>
          </View>
        ) : null
      }
      <View style={styles.list}>
        {
          list.map(({ id, name }) => <Item name={name} id={id} key={id} change={setApiSourceId} />)
        }
        {
          userApiList.map(({ id, name, desc, statusLabel }) => <Item name={name} desc={desc} statusLabel={statusLabel} id={id} key={id} change={setApiSourceId} />)
        }
      </View>
      <View style={styles.btn}>
        <Button onPress={handleShow}>{t('setting_basic_source_user_api_btn')}</Button>
      </View>
      <UserApiEditModal ref={modalRef} />
    </SubTitle>
  )
})

const styles = createStyle({
  autoSwitch: {
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  autoSwitchText: {
    flexShrink: 1,
    marginRight: 6,
  },
  autoSwitchBtn: {
    marginTop: 4,
  },
  list: {
    flexGrow: 0,
    flexShrink: 1,
    // flexDirection: 'row',
    // flexWrap: 'wrap',
  },
  btn: {
    marginTop: 10,
    flexDirection: 'row',
  },
  sourceLabel: {

  },
  sourceDesc: {

  },
  sourceStatus: {

  },
})
