import type { ControlCommand, ControlState, FrameSettings } from '@frame/shared';

const commands: Record<string, ControlCommand | string> = {
  pause: {cmd:'pause'},
  resume: {cmd:'resume'},
  next: {cmd:'next'},
  show_new: {cmd:'show_new'},
  evening_on: {cmd:'evening',value:true},
  evening_off: {cmd:'evening',value:false},
  evening_auto: {cmd:'evening',value:null},
  theme: '{"cmd":"theme","value":{{ theme_id | to_json }}}',
  theme_auto: {cmd:'theme',value:null},
  dim: '{"cmd":"dim","value":{{ level | to_json }}}',
  reload: {cmd:'reload'},
};
const attributes = [
  'last_seen', 'theme', 'evening', 'paused', 'dim', 'chapter_kind', 'chapter_title',
  'visible_photos', 'fps', 'viewport', 'photos_total', 'last_sync', 'last_sync_error', 'new_photos_24h',
] satisfies (keyof ControlState)[];

export function controlYaml(origin: string, id: string) {
  const prefix = `family_frame_${id.replaceAll('-','_')}`;
  const endpoint = `${origin}/api/control/${id}`;
  const secret = `${prefix}_authorization`;
  const authorization = `Authorization: !secret ${secret}`;
  return `# In secrets.yaml, replace YOUR_CONTROL_TOKEN with the control token shown above:
# ${secret}: "Bearer YOUR_CONTROL_TOKEN"
# In configuration.yaml, merge into any existing rest_command, rest and template sections.
rest_command:
${Object.entries(commands).map(([name, payload]) => `  ${prefix}_${name}:
    url: ${JSON.stringify(endpoint)}
    method: post
    headers:
      ${authorization}
    content_type: application/json
    payload: '${typeof payload === 'string' ? payload : JSON.stringify(payload)}'`).join('\n')}

rest:
  - resource: ${JSON.stringify(`${endpoint}/state`)}
    scan_interval: 60
    headers:
      ${authorization}
    sensor:
      - name: "${prefix}_state"
        unique_id: ${prefix}_state
        value_template: "{{ 'online' if value_json.online else 'offline' }}"
        json_attributes:
${attributes.map(key => `          - ${key}`).join('\n')}

template:
  - binary_sensor:
      - name: "${prefix}_online"
        unique_id: ${prefix}_online
        device_class: connectivity
        state: "{{ is_state('sensor.${prefix}_state', 'online') }}"
      - name: "${prefix}_evening"
        unique_id: ${prefix}_evening
        availability: "{{ is_state('sensor.${prefix}_state', 'online') }}"
        state: "{{ state_attr('sensor.${prefix}_state', 'evening') == true }}"
`;
}

export function scheduledEvening({evening, timeZone}: FrameSettings, now: number) {
  const {enabled, start, end} = evening;
  if (!enabled || start === end) return false;
  const hm = new Intl.DateTimeFormat('en-GB', {timeZone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'}).format(now);
  return start < end ? hm >= start && hm < end : hm >= start || hm < end;
}

/** Bounded fixed windows, keyed only by the socket IP or a verified frame ID. */
export function controlRateLimit(now: () => number, max: number) {
  const windows = new Map<string, {count: number; until: number}>();
  return (key: string) => {
    const when = now();
    let window = windows.get(key);
    if (!window || window.until <= when) {
      if (windows.size >= 4096) {
        for (const [id, hit] of windows) if (hit.until <= when) windows.delete(id);
        if (windows.size >= 4096) return 60;
      }
      windows.set(key, window = {count:0,until:when + 60_000});
    }
    if (window.count >= max) return Math.ceil((window.until - when) / 1000);
    window.count++;
    return 0;
  };
}
