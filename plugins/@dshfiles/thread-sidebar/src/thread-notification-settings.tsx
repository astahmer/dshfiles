import { Alert, AlertDescription } from '@dshfiles/plugin-ui/components/ui/alert'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { FieldDescription, FieldLegend, FieldSet } from '@dshfiles/plugin-ui/components/ui/field'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { Label } from '@dshfiles/plugin-ui/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dshfiles/plugin-ui/components/ui/select'
import { Switch } from '@dshfiles/plugin-ui/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { usePlugin, type NotificationPermissionState } from '@dshfiles/dshx/client'
import { useId, useState } from 'react'
import type { ThreadSidebarTranslate } from './thread-view-manager.js'
import {
  THREAD_NOTIFICATION_CATEGORIES,
  THREAD_NOTIFICATION_PLACEMENTS,
  ThreadNotificationModel,
  storedNotificationSoundsMuted,
  storedNotificationsMuted,
  type ThreadNotificationCategories,
  type ThreadNotificationCategory,
  type ThreadNotificationDelivery,
  type ThreadNotificationPlacement,
  type ThreadNotificationSound,
} from './thread-notifications.js'
import { ThreadNotificationAudioModel } from './thread-notification-audio.js'

const categoryLabelKeys = {
  'approval-needed': 'threadSidebarApprovalNeeded',
  'input-needed': 'threadSidebarInputNeeded',
  'agent-message': 'threadSidebarAgentMessages',
  'turn-finished': 'threadSidebarTurnFinished',
  stopped: 'threadSidebarStopped',
  failed: 'threadSidebarFailed',
} as const satisfies Record<ThreadNotificationCategory, Parameters<ThreadSidebarTranslate>[0]>

const deliveryLabelKeys = {
  off: 'threadSidebarDeliveryOff',
  'in-app': 'threadSidebarDeliveryInApp',
  system: 'threadSidebarDeliverySystem',
  both: 'threadSidebarDeliveryBoth',
} as const satisfies Record<ThreadNotificationDelivery, Parameters<ThreadSidebarTranslate>[0]>

const soundLabelKeys = {
  soft: 'threadSidebarSoundSoft',
  chime: 'threadSidebarSoundChime',
  bright: 'threadSidebarSoundBright',
  low: 'threadSidebarSoundLow',
} as const satisfies Record<ThreadNotificationSound, Parameters<ThreadSidebarTranslate>[0]>

const permissionLabelKeys = {
  default: 'threadSidebarNotificationsPermissionHint',
  granted: 'threadSidebarNotificationsAllowed',
  denied: 'threadSidebarNotificationsPermission',
  unsupported: 'threadSidebarNotificationsUnavailable',
} satisfies Record<NotificationPermissionState, Parameters<ThreadSidebarTranslate>[0]>

const deliveryOptions: readonly ThreadNotificationDelivery[] = ['off', 'in-app', 'system', 'both']
const soundOptions: readonly ThreadNotificationSound[] = ['soft', 'chime', 'bright', 'low']
const notificationDurations = [0, 3, 5, 10, 15, 30, 60] as const

const placementLabelKeys = {
  'top-left': 'threadSidebarNotificationTopLeft',
  'top-center': 'threadSidebarNotificationTopCenter',
  'top-right': 'threadSidebarNotificationTopRight',
  'bottom-left': 'threadSidebarNotificationBottomLeft',
  'bottom-center': 'threadSidebarNotificationBottomCenter',
  'bottom-right': 'threadSidebarNotificationBottomRight',
} as const

/**
 * One labelled choice on the kit Select (round ten: these were outline buttons opening a menu, with no chevron, so they
 * read as text fields). Its trigger draws the chevron and is 44px on a touch screen.
 */
const ChoiceSelect = <T extends string>(props: {
  readonly id: string
  readonly label: string
  readonly name?: string | undefined
  readonly value: T
  readonly options: readonly T[]
  readonly labelOf: (value: T) => string
  readonly onChange: (value: T) => void
}): JSX.Element => (
  <div className="dshx:grid dshx:min-w-0 dshx:gap-1">
    <Label htmlFor={props.id} className="dshx:text-xs dshx:font-normal dshx:text-muted-foreground">
      {props.label}
    </Label>
    <Select
      value={props.value}
      onValueChange={value => {
        const next = props.options.find(option => option === value)
        if (next !== undefined) props.onChange(next)
      }}
    >
      <SelectTrigger id={props.id} className="dshx:w-full dshx:min-w-0" {...(props.name === undefined ? {} : { 'aria-label': props.name })}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {props.options.map(option => (
          <SelectItem key={option} value={option}>
            {props.labelOf(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </div>
)

interface ThreadNotificationSettingsProps {
  readonly categories: ThreadNotificationCategories
  readonly notificationPlacement: ThreadNotificationPlacement
  readonly notificationDurationSeconds: number
  readonly onChange: (categories: ThreadNotificationCategories) => void
  readonly onPresentationChange: (presentation: {
    readonly notificationPlacement?: ThreadNotificationPlacement
    readonly notificationDurationSeconds?: number
  }) => void
  readonly t: ThreadSidebarTranslate
}

export const ThreadNotificationSettings = (props: ThreadNotificationSettingsProps): JSX.Element => {
  const id = useId()
  const placementId = `${id}-placement`
  const timeoutId = `${id}-timeout`
  const plugin = usePlugin()
  const [permission, setPermission] = useState(plugin.notifications.permission)
  const [audioUnavailable, setAudioUnavailable] = useState(false)
  const notificationSoundsMuted = storedNotificationSoundsMuted.useValue()
  const notificationsMuted = storedNotificationsMuted.useValue()
  const hasSystemRoute = THREAD_NOTIFICATION_CATEGORIES.some(category =>
    ThreadNotificationModel.notificationRouteHasSystem(props.categories[category].delivery),
  )

  const updateCategory = (category: ThreadNotificationCategory, patch: Partial<ThreadNotificationCategories[ThreadNotificationCategory]>): void => {
    props.onChange({ ...props.categories, [category]: { ...props.categories[category], ...patch } })
    if (patch.sound === true) void ThreadNotificationAudioModel.unlock().then(available => setAudioUnavailable(!available))
  }

  const previewSound = async (category: ThreadNotificationCategory): Promise<void> => {
    const preference = props.categories[category]
    setAudioUnavailable(!(await ThreadNotificationAudioModel.preview(preference.soundPreset, preference.volume)))
  }

  return (
    <FieldSet className="dshx:gap-3">
      <FieldLegend>{props.t('threadSidebarNotifications')}</FieldLegend>
      <FieldDescription>{props.t('threadSidebarNotificationPrivacy')}</FieldDescription>
      <FieldDescription>{props.t('threadSidebarSoundScopeHint')}</FieldDescription>
      {/* Two switches that stay put, shown on when on (round ten): the buttons said the opposite action and drew no state. */}
      <ToggleGroup
        type="multiple"
        variant="outline"
        aria-label={props.t('threadSidebarNotifications')}
        className="dshx:flex-wrap"
        value={[...(notificationsMuted ? ['snooze'] : []), ...(notificationSoundsMuted ? ['mute-sounds'] : [])]}
        onValueChange={values => {
          if (values.includes('snooze') !== notificationsMuted) storedNotificationsMuted.set(values.includes('snooze'))
          if (values.includes('mute-sounds') !== notificationSoundsMuted) storedNotificationSoundsMuted.set(values.includes('mute-sounds'))
        }}
      >
        <ToggleGroupItem value="snooze" data-notification-toggle="snooze">
          {props.t('threadSidebarSnoozeNotifications')}
        </ToggleGroupItem>
        <ToggleGroupItem value="mute-sounds" data-notification-toggle="mute-sounds">
          {props.t('threadSidebarMuteNotificationSounds')}
        </ToggleGroupItem>
      </ToggleGroup>
      <div className="dshx:grid dshx:grid-cols-2 dshx:gap-2 dshx:@max-pane-narrow:grid-cols-1">
        <ChoiceSelect
          id={placementId}
          label={props.t('threadSidebarNotificationPlacement')}
          value={props.notificationPlacement}
          options={THREAD_NOTIFICATION_PLACEMENTS}
          labelOf={placement => props.t(placementLabelKeys[placement])}
          onChange={notificationPlacement => props.onPresentationChange({ notificationPlacement })}
        />
        <ChoiceSelect
          id={timeoutId}
          label={props.t('threadSidebarNotificationTimeout')}
          value={String(props.notificationDurationSeconds)}
          options={notificationDurations.map(String)}
          labelOf={value =>
            value === '0' ? props.t('threadSidebarNotificationUntilDismissed') : props.t('threadSidebarNotificationDurationSeconds', { count: Number(value) })
          }
          onChange={value => props.onPresentationChange({ notificationDurationSeconds: Number(value) })}
        />
      </div>
      {audioUnavailable ? (
        <Alert variant="warning">
          <AlertDescription>{props.t('threadSidebarAudioUnavailable')}</AlertDescription>
        </Alert>
      ) : null}
      {THREAD_NOTIFICATION_CATEGORIES.map(category => {
        const preference = props.categories[category]
        const label = props.t(categoryLabelKeys[category])
        const deliveryId = `${id}-${category}-delivery`
        const soundId = `${id}-${category}-sound`
        const presetId = `${id}-${category}-preset`
        const volumeId = `${id}-${category}-volume`
        return (
          <div key={category} className="dshx:grid dshx:min-w-0 dshx:gap-2 dshx:border-t dshx:pt-2">
            <span className="dshx:text-xs dshx:font-medium">{label}</span>
            <div className="dshx:grid dshx:grid-cols-2 dshx:items-end dshx:@max-pane-narrow:grid-cols-1 dshx:gap-2">
              <ChoiceSelect
                id={deliveryId}
                label={props.t('threadSidebarDelivery')}
                name={`${label}: ${props.t('threadSidebarDelivery')}`}
                value={preference.delivery}
                options={deliveryOptions}
                labelOf={delivery => props.t(deliveryLabelKeys[delivery])}
                onChange={delivery => updateCategory(category, { delivery })}
              />
              {/* The kit Switch, 44px on touch (round ten: a 16px checkbox). */}
              <div className="dshx:flex dshx:min-h-(--dshx-control-h) dshx:items-center dshx:gap-2 dshx:justify-self-start">
                <Switch
                  id={soundId}
                  aria-label={`${label}: ${props.t('threadSidebarNotificationSound')}`}
                  checked={preference.sound}
                  onCheckedChange={checked => updateCategory(category, { sound: checked })}
                />
                <Label htmlFor={soundId} className="dshx:font-normal">
                  {props.t('threadSidebarNotificationSound')}
                </Label>
              </div>
            </div>
            {preference.sound ? (
              <div className="dshx:grid dshx:grid-cols-2 dshx:items-end dshx:@max-pane-narrow:grid-cols-1 dshx:gap-2">
                <ChoiceSelect
                  id={presetId}
                  label={props.t('threadSidebarSoundPreset')}
                  name={`${label}: ${props.t('threadSidebarSoundPreset')}`}
                  value={preference.soundPreset}
                  options={soundOptions}
                  labelOf={soundPreset => props.t(soundLabelKeys[soundPreset])}
                  onChange={soundPreset => updateCategory(category, { soundPreset })}
                />
                <div className="dshx:grid dshx:gap-1">
                  <Label htmlFor={volumeId} className="dshx:text-xs dshx:font-normal dshx:text-muted-foreground">
                    {props.t('threadSidebarNotificationVolume')}: {Math.round(preference.volume * 100)}%
                  </Label>
                  <Input
                    id={volumeId}
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={preference.volume}
                    onChange={event => updateCategory(category, { volume: Number(event.currentTarget.value) })}
                  />
                </div>
                <Button size="sm" type="button" variant="outline" className="dshx:justify-self-start" onClick={() => void previewSound(category)}>
                  {props.t('threadSidebarPreviewSound')}
                </Button>
              </div>
            ) : null}
          </div>
        )
      })}
      {hasSystemRoute ? (
        <div className="dshx:grid dshx:gap-1">
          <span className="dshx:text-xs dshx:font-medium">{props.t('threadSidebarSystemNotifications')}</span>
          {permission === 'default' ? (
            <Button
              size="sm"
              type="button"
              variant="outline"
              className="dshx:justify-start"
              onClick={() => void plugin.notifications.requestPermission().then(setPermission)}
            >
              {props.t('threadSidebarAllowSystemNotifications')}
            </Button>
          ) : null}
          <p className="dshx:text-xs dshx:text-muted-foreground">{props.t(permissionLabelKeys[permission])}</p>
        </div>
      ) : null}
    </FieldSet>
  )
}
