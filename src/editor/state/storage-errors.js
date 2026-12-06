export function historyWriteMessage(error) {
  const message = String(error?.message || error);
  return /ENOSPC|no space left on device/i.test(message)
    ? '磁盘空间不足，历史记录暂未写入；当前会话的撤销记录仍保留。释放空间后将自动重试。'
    : '历史记录写入失败：' + message;
}
