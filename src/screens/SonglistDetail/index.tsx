import { useCallback, useEffect, useRef } from 'react'
import { View } from 'react-native'

import MusicList, { type MusicListType } from './MusicList'
import PageContent from '@/components/PageContent'
import StatusBar from '@/components/common/StatusBar'
import { setComponentId } from '@/core/common'
import { COMPONENT_IDS } from '@/config/constant'
import { type ListInfoItem } from '@/store/songlist/state'
import PlayerBar from '@/components/player/PlayerBar'
import { ListInfoContext } from './state'
import Aside from '@/screens/Home/Horizontal/Aside'
import { pop } from '@/navigation'
import { useHorizontalMode } from '@/utils/hooks'
import { useStatusbarHeight } from '@/store/common/hook'
import { isCarModeEnabled } from '@/config/carMode'

const carMode = isCarModeEnabled()


export default ({ componentId, info }: { componentId: string, info: ListInfoItem }) => {
  const musicListRef = useRef<MusicListType>(null)
  const isUnmountedRef = useRef(false)

  // 【v88】车机横屏：补上左侧常驻导航栏。本页是独立路由页，原先只有全宽列表，
  // 从首页点进歌单/排行榜后导航栏就没了。结构与首页一致：Aside + 右栏(列表 + 播放栏)
  const isHorizontalMode = useHorizontalMode()
  const statusBarHeight = useStatusbarHeight()
  const showAside = carMode && isHorizontalMode
  // 点导航任意项：先关掉本页，交给首页响应（与播放页 handleAsideNavigate 一致）
  const handleAsideNavigate = useCallback(() => {
    void pop(componentId)
  }, [componentId])

  useEffect(() => {
    setComponentId(COMPONENT_IDS.songlistDetail, componentId)

    isUnmountedRef.current = false

    musicListRef.current?.loadList(info.source, info.id)


    return () => {
      isUnmountedRef.current = true
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])


  const content = (
    <ListInfoContext.Provider value={info}>
      <MusicList ref={musicListRef} componentId={componentId} noSafeTop={showAside} />
    </ListInfoContext.Provider>
  )

  return (
    <PageContent>
      <StatusBar />
      {
        showAside
          ? (
              <View style={{ flex: 1, flexDirection: 'row', paddingTop: statusBarHeight }}>
                <Aside onBeforeNavigate={handleAsideNavigate} />
                <View style={{ flex: 1 }}>
                  {content}
                  <PlayerBar />
                </View>
              </View>
            )
          : (
              <>
                {content}
                <PlayerBar />
              </>
            )
      }
    </PageContent>
  )
}

// const styles = createStyle({
//   container: {
//     width: '100%',
//     flex: 1,
//     flexDirection: 'row',
//     borderTopWidth: BorderWidths.normal,
//   },
//   content: {
//     flex: 1,
//   },
// })
