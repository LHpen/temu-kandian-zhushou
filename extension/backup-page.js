// 备份时临时开的看不见的页面：把备份内容变成一个能保存的文件地址，存完就关。
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "ops-backup-blob" || sender.id !== chrome.runtime.id) return;
  sendResponse({ url: URL.createObjectURL(new Blob([message.text], { type: "application/json" })) });
});
