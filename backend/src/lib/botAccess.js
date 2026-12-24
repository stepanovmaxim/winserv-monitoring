'use strict';

// Who may use the Telegram bot, and which hide/show actions a chat may flip.
// Admin chats: everything. Any other chat: only actions that list it in
// "allowed chats" (the field's own hint: empty = admin only). Pure, unit-tested.

const list = (s) => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

function chatRole(config, chatId) {
  const id = String(chatId);
  if (list(config.authorized_chats).includes(id)) return 'admin';
  if (list(config.viewer_chats).includes(id)) return 'viewer';
  return null;
}

function canToggle(config, chatId, action) {
  const role = chatRole(config, chatId);
  if (role === 'admin') return true;
  return role === 'viewer' && list(action && action.allowed_chats).includes(String(chatId));
}

module.exports = { chatRole, canToggle };
