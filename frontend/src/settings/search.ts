import {settingsPaths, type SettingsSection} from '../application/navigation';

export type SettingTarget = 'persistence' | 'usage' | 'level' | 'local' | 'library' | 'server';
export type SettingMatch = {
  section: SettingsSection;
  target: SettingTarget;
  label: string;
  keywords: string;
};

const entries: readonly SettingMatch[] = [
  {section:'storage', target:'persistence', label:'持久存储', keywords:'浏览器存储 申请保留 缓存 权限'},
  {section:'storage', target:'usage', label:'本站存储用量', keywords:'浏览器存储 站点数据 磁盘空间 配额'},
  {section:'resources', target:'local', label:'本机资源', keywords:'资源中心 下载中心 下载任务 文件 模型 移除'},
  {section:'resources', target:'library', label:'资源库', keywords:'资源中心 文件 模型 资源包 标签'},
  {section:'resources', target:'server', label:'仿真服务', keywords:'资源中心 安装 仿真主机'},
  {section:'console', target:'level', label:'日志级别', keywords:'仿真控制台 电控输出 调试 信息 警告 错误 debug info warn error'},
];

export function findSettings(query:string, access:{
  workspace:boolean; storage:boolean; library:boolean; server:boolean;
}) {
  const words = query.trim().toLowerCase().split(/\s+/);
  return entries.filter(({label, keywords, target}) => {
    if (target === 'library' ? !access.library : target === 'server' ? !access.server
      : target === 'level' ? !access.workspace : !access.storage) return false;
    const text = label + ' ' + keywords;
    return words.every(word => text.includes(word));
  });
}

export function settingPath({section, target}:SettingMatch) {
  if (section !== 'resources') return settingsPaths[section];
  return settingsPaths.resources + (target === 'server' ? '?target=server' : '?tab=' + target);
}
