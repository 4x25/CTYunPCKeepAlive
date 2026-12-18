import { mount } from 'nsh'
import { Shell } from './Shell'

// NSH 测试宿主没有命令行参数。与发布包 --demo 走同一棵组件树。
mount(() => <Shell demo />)
