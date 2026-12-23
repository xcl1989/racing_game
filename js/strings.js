// UI copy only. Keep persisted IDs, prices and DOM markup in their owning modules.

export const cameraLabels = ['远追尾', '近追尾', '引擎盖', '驾驶舱'];
export const cameraHint = (label) => `视角：${label}，点击切换`;
export const shopText = {
  speed: '极速',
  accel: '加速',
  brake: '刹车',
  grip: '操控',
  offroadLabel: '越野',
  owned: '✓ 已入库',
  loading: '车模调运中…',
  start: '✓ 开上它',
  switchCar: '✓ 换这辆',
  red: '深红',
  blue: '海湾蓝',
  white: '珍珠白',
  black: '曜岩黑',
  orange: '烈焰橙',
  yellow: '竞速黄',
  factory: '原厂',
  none: '无贴花',
  fixedPaint: '该车保留原厂涂装',
  full: '存档已满（3 个），请先在「存档管理」删除旧档',
};

export const carTone = (tone, kmh, frontShare) => {
  const drive = frontShare === 1 ? '前驱' : frontShare === 0 ? '后驱' : '四驱';
  return `${tone} · ${drive} · 极速 ${kmh} km/h`;
};
export const missingCredits = (price, missing) => `🔒 ${price} 💎（还差 ${missing}）`;
export const buyCarLabel = (price) => `🛒 购买 ${price} 💎`;
export const boughtDecal = (label) => `已购入「${label}」 · 适用于车库所有座驾`;
export const newGarage = (name) => `🗂 新存档已创建 · ${name} 免费入库`;
export const switchedCar = (name, credits) => `已换驾 ${name} · 💎 余额 ${credits}`;
export const drivingCar = (name) => `已驾驶 ${name} — 开到彩色光柱可参加比赛`;
export const bootText = {
  engine: '正在启动引擎…',
  track: '正在铺设环道与土路肩…',
  world: '正在生成高速公路与城市街区…',
  forest: '正在种植森林与摆放岩石…',
  rails: '正在架设护栏与路牌…',
  cars: '正在调运车辆…',
  warm: '正在热车…',
  ready: '准备发车！',
};

export const menuText = {
  gyroOn: '倾斜手机回正，开启瞬间的握持姿态 = 回正位',
  gyroOff: '陀螺仪已关闭，改用虚拟按键',
  needSave: '新建或读取存档后即可参加挑战',
  claimed: '✓ 已领取',
};

export const weatherNotice = (name) => `天气转${name}了`;
export const padNotice = (id) => `已连接手柄：${id}`;
export const freeMode = (name) => `自由漫游 · ${name}`;
export const loadedSlot = (name) => `📂 已读取「${name}」 · 继续你的旅程`;
export const dailyHeading = (day) => `今日挑战 · ${day}`;
export const achievementsHeading = (done, total) => `成就 · ${done} / ${total}`;

export function settingsLabels({ quality, adaptive, lighting, headlights, sound, gyro }) {
  const toggle = enabled => enabled ? '开' : '关';
  return {
    quality: `特效: ${quality ? '高' : '低'}`,
    adaptive: `自适应: ${toggle(adaptive)}`,
    lighting: `光照: ${lighting}`,
    headlights: `车灯: ${headlights ? '自动' : '关'}`,
    sound: `声音: ${toggle(sound)}`,
    gyro: `陀螺仪: ${toggle(gyro)}`,
  };
}

export const slotText = {
  removeBroken: '删除损坏存档',
  exportError: '无法导出此存档',
  renamePrompt: '存档名称：',
  readError: '无法读取备份文件',
};

export const confirmBroken = (number) => `确定删除损坏的存档 ${number}？`;
export const confirmDelete = (number, name) => `确定删除「存档 ${number} · ${name}」？不可恢复！`;
export const importedSlot = (number) => `已导入到存档 ${number}`;
export const importErrors = { size: '备份文件太大', format: '不是受支持的 NEON RUSH 备份',
      full: '暂无空槽，未覆盖任何存档', storage: '浏览器存储不可用' };
export const slotTitle = number => `存档 ${number}`;
export const slotLabels = {
  create: '新存档 · 选一辆首车出发',
  unreadable: '无法读取',
  load: '▶ 继续',
  backup: '导出',
  rename: '重命名',
  remove: '删除存档',
  credits: '积分',
  champion: '冠军',
  times: '次',
};

export const roamText = {
  distance: '限时里程', speed: '持续高速', rival: '街头超车',
  invite: seconds => `邀约 ${seconds}s`,
  accept: '接受', skip: '略过', cancel: '放弃',
  distanceGoal: '20 秒内沿路行驶 400 m',
  speedGoal: '18 秒内连续 6 秒 ≥ 90 km/h',
  rivalGoal: '15 秒内无碰撞超越标记车辆',
  lost: '挑战结束 · 对手已离开', hit: '挑战结束 · 发生碰撞',
  timeout: '挑战结束 · 时间到', offroad: '挑战结束 · 驶离道路',
  won: (title, reward) => `${title}完成 · 💎 +${reward}`,
  gap: metres => metres > 0 ? `距对手 ${metres} m` : '保持领先至 5 m',
};
