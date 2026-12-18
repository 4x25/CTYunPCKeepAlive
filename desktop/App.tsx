import { mount } from 'nsh'
import { Application } from 'nsh/desktop'
import { Shell } from './Shell'

const demo = Application.launch().args.includes('--demo')
mount(() => <Shell demo={demo} />)
