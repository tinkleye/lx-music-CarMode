export const bHh = '624868746c'

export const headers = {
  'User-Agent': 'lx-music mobile request',
  [bHh]: [bHh],
}


// 【v69】取址超时 15s → 8s：切换源/取址是"快失败快切换"场景，
// 8 秒足够判断源死活，缩短后"切源等很久"大幅缓解
export const timeout = 8000
