import { colorScheme, Image, platform, signal, token } from 'nsh'
import cloud from 'heroicons/24/outline/cloud.svg'
import desktop from 'heroicons/24/outline/computer-desktop.svg'
import points from 'heroicons/24/outline/gift.svg'
import tokenIcon from 'heroicons/24/outline/sparkles.svg'
import logs from 'heroicons/24/outline/document-text.svg'
import add from 'heroicons/24/outline/plus.svg'
import refresh from 'heroicons/24/outline/arrow-path.svg'
import settings from 'heroicons/24/outline/adjustments-horizontal.svg'
import remove from 'heroicons/24/outline/trash.svg'
import sun from 'heroicons/24/outline/sun.svg'
import moon from 'heroicons/24/outline/moon.svg'
import warning from 'heroicons/24/outline/exclamation-triangle.svg'
import github from '@lobehub/icons-static-svg/icons/github.svg'

const icons = { cloud, desktop, points, token: tokenIcon, logs, add, refresh, settings, remove, sun, moon, warning, github }
export type IconName = keyof typeof icons

export function Icon(props: { name: IconName; color?: 'primary' | 'primary-content' | 'subtle' | 'warning' | 'error'; size?: number }) {
  const useVariant = signal(platform.os === 'windows')
  const color = () => props.color ?? 'subtle'
  const source = () => {
    const asset = icons[props.name]
    return useVariant() ? `${asset.url}.${colorScheme()}.${color()}.svg` : asset
  }
  return <Image src={source()} onError={() => useVariant.set(false)}
    style={{ width: props.size ?? 18, height: props.size ?? 18, tintColor: useVariant() ? undefined : token(color()) }} />
}
