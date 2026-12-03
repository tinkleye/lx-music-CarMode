import Btn from './Btn'
import { navigations } from '@/navigation'
import commonState from '@/store/common/state'


export default ({ boxSize }: { boxSize?: number }) => {
  const handleShowCommentScreen = () => {
    navigations.pushCommentScreen(commonState.componentIds.playDetail!)
  }

  return <Btn icon="comment" boxSize={boxSize} onPress={handleShowCommentScreen} />
}
