import { isLocalMedia, mediaId, tracks, type Channel, type MediaConfig, type Track, type Video } from './model';

export function updateList(config: MediaConfig, kind: Channel, items: Track[]): MediaConfig {
  if (kind !== 'video') return { ...config, playlists: { ...config.playlists, [kind]: items } };
  const videos = items.filter((item): item is Video => 'mimeType' in item && 'sizeBytes' in item);
  const videoGroup = videos.some(item => item.group === config.videoGroup) ? config.videoGroup : '';
  return { ...config, videos, videoGroup };
}

export function move(items: Track[], from: number, to: number): Track[] {
  if (!items[from] || !items[to] || from === to) return items;
  const copy = items.slice();
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

export function fileLimit(kind: Channel) {
  return kind === 'video' ? 20 : 100;
}

export function checkFiles(config: MediaConfig, kind: Channel, files: File[]) {
  const remaining = fileLimit(kind) - tracks(config, kind).length;
  if (files.length > remaining) return `列表还可添加 ${Math.max(0, remaining)} 项，请减少文件数量`;
  const video = kind === 'video';
  const pattern = video ? /\.(webm|mp4)$/i : /\.(mp3|ogg|wav)$/i;
  const max = video ? 1024 : 20;
  for (const file of files) {
    if (!pattern.test(file.name)) return file.name + ' 格式不支持';
    if (!file.size) return file.name + ' 是空文件';
    if (file.size > max * 1024 * 1024) return file.name + (video ? ' 超过 1 GB' : ` 超过 ${max} MB`);
  }
}

export function uploaded(file: File, url: string, kind: Channel, group: string): Track | Video {
  if (!isLocalMedia(url)) throw new Error('上传未返回本机地址');
  const item = { id: mediaId(), url, name: file.name, sizeBytes: file.size };
  if (kind !== 'video') return item;
  return { ...item, mimeType: /\.webm$/i.test(file.name) ? 'video/webm' : 'video/mp4', group };
}
