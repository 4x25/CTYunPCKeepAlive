import { Text, View, type JSX } from 'nsh'
import { Button, Switch } from 'nsh/base'
import { Icon, type IconName } from './icons'

export const field = 'rounded-lg border border-base-300 px-3 py-2 text-sm text-base-content bg-base-100 focus:border-primary'
export const card = 'rounded-xl border border-base-300 bg-base-100 overflow-hidden'
export const row = 'flex-row items-center border-b border-base-300 px-4'
export const header = `${row} h-10 bg-base-200/60`
export const dim = 'text-xs text-subtle'
export const label = 'text-sm font-medium text-base-content'

export function Action(props: {
  text: string
  onPress: () => void
  icon?: IconName
  kind?: 'primary' | 'quiet' | 'danger' | 'soft'
  disabled?: boolean
  id?: string
}) {
  const style = () => {
    switch (props.kind) {
      case 'primary': return 'bg-primary hover:opacity-90'
      case 'danger': return 'bg-error/10 hover:bg-error/20'
      case 'quiet': return 'hover:bg-base-200'
      case 'soft': return 'bg-selected hover:bg-primary/20'
      default: return 'border border-base-300 bg-base-100 hover:bg-base-200'
    }
  }
  const ink = () => props.kind === 'primary' ? 'primary-content' : props.kind === 'danger' ? 'error'
    : props.kind === 'soft' ? 'primary' : 'subtle'
  return (
    <Button testID={props.id} disabled={props.disabled} onPress={props.onPress}
      class={`h-8 flex-row items-center justify-center gap-1.5 rounded-lg px-3 active:opacity-70 disabled:opacity-40 ${style()}`}>
      <If when={props.icon}>{icon => <Icon name={icon()} size={16} color={ink()} />}</If>
      <Text class={`text-[13px] font-medium text-${ink()}`}>{props.text}</Text>
    </Button>
  )
}

export function Toggle(props: { on: boolean; disabled?: boolean; name: string; change: (checked: boolean) => void }) {
  return <Switch checked={props.on} disabled={props.disabled} accessibilityLabel={props.name}
    onChange={({ checked }) => props.change(checked)} class="py-2 disabled:opacity-40"
    trackClass="w-9 rounded-full bg-track p-0.5 checked:bg-primary"
    thumbClass="size-4 rounded-full bg-white transition-transform checked:translate-x-4" />
}

export function Badge(props: { text: string; tone: string }) {
  return <View class={`self-start rounded-md px-2 py-1 bg-${props.tone}/10`}>
    <Text class={`text-xs font-medium text-${props.tone}`}>{props.text}</Text>
  </View>
}

export function Stat(props: { title: string; value: string; tone?: string; children?: JSX.Element }) {
  return <View class="flex-1 gap-1.5">
    <Text class={dim}>{props.title}</Text>
    <Text class={`text-[22px] font-semibold ${props.tone ? `text-${props.tone}` : 'text-base-content'}`}>{props.value}</Text>
    {props.children}
  </View>
}

export function Progress(props: { ratio: number }) {
  return <View class="mt-1 h-1.5 rounded-full bg-base-300">
    <View class="h-1.5 rounded-full bg-primary" style={{ width: `${props.ratio * 100}%` }} />
  </View>
}

export function Empty(props: { title: string; hint?: string; children?: JSX.Element }) {
  return <View class="flex-1 items-center justify-center gap-4 p-8">
    <View class="rounded-2xl bg-selected p-4"><Icon name="cloud" size={40} color="primary" /></View>
    <Text class="text-lg font-semibold text-base-content">{props.title}</Text>
    <If when={props.hint}><Text class="text-sm text-subtle text-center">{props.hint}</Text></If>
    {props.children}
  </View>
}
