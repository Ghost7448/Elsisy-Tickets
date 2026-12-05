const { AttachmentBuilder } = require('discord.js');

function escapeHTML(text = '') {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function safeUrl(url = '') {
    const value = String(url);
    return /^(https?:\/\/|data:image\/)/i.test(value) ? escapeHTML(value) : '#';
}

function formatTime(date) {
    return new Date(date).toLocaleString('ar-EG', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Africa/Cairo'
    });
}

function replaceMentions(text, maps = {}) {
    let value = String(text || '');
    value = value.replace(/<@!?(\d+)>/g, (_, id) => `@${maps.users?.[id]?.name || maps.users?.[id] || id}`);
    value = value.replace(/<@&(\d+)>/g, (_, id) => `@${maps.roles?.[id]?.name || maps.roles?.[id] || id}`);
    value = value.replace(/<#(\d+)>/g, (_, id) => `#${maps.channels?.[id] || id}`);
    return value;
}

function renderMarkdown(source) {
    const protectedParts = [];
    const hold = html => { const key = '\uE000' + protectedParts.length + '\uE001'; protectedParts.push(html); return key; };
    let value = escapeHTML(String(source || ''));
    value = value.replace(/\x60{3}([^\n]*)\n([\s\S]*?)\x60{3}/g, (_, language, code) => hold('<pre class="code-block"><code>' + code + '</code></pre>'));
    value = value.replace(/\x60([^\n\x60]+)\x60/g, (_, code) => hold('<code class="inline-code">' + code + '</code>'));
    value = value.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => '<a class="message-link" href="' + safeUrl(url) + '" target="_blank" rel="noreferrer">' + label + '</a>');
    value = value.replace(/^(#{1,3})\s+(.+)$/gm, (_, hashes, heading) => '<div class="md-heading md-h' + hashes.length + '">' + heading + '</div>');
    value = value.replace(/^&gt;\s?(.+)$/gm, '<blockquote class="md-quote">$1</blockquote>');
    value = value.replace(/\*\*\*(.+?)\*\*\*/gs, '<strong><em>$1</em></strong>');
    value = value.replace(/\*\*(.+?)\*\*/gs, '<strong>$1</strong>');
    value = value.replace(/__(.+?)__/gs, '<u>$1</u>');
    value = value.replace(/~~(.+?)~~/gs, '<del>$1</del>');
    value = value.replace(/\|\|(.+?)\|\|/gs, '<span class="spoiler">$1</span>');
    value = value.replace(/\*(.+?)\*/gs, '<em>$1</em>');
    value = value.replace(/(^|[\s(])_(.+?)_(?=$|[\s).,!?:;])/g, '$1<em>$2</em>');
    value = value.replace(/\n/g, '<br>');
    return value.replace(/\uE000(\d+)\uE001/g, (_, index) => protectedParts[Number(index)] || '');
}

function renderDiscordText(text, maps = {}) {
    const source = String(text || '');
    const tokenPattern = /<(a?):([a-zA-Z0-9_]{2,32}):(\d+)>|<@!?(\d+)>|<@&(\d+)>|<#(\d+)>/g;
    const tokens = [];
    const plain = source.replace(tokenPattern, (...args) => {
        const match = args.slice(0, 7);
        let html = '';
        if (match[3]) {
            const extension = match[1] === 'a' ? 'gif' : 'png';
            const url = 'https://cdn.discordapp.com/emojis/' + match[3] + '.' + extension + '?size=48&quality=lossless';
            html = '<img class="custom-emoji" src="' + url + '" alt=":' + escapeHTML(match[2]) + ':" title=":' + escapeHTML(match[2]) + ':">';
        } else if (match[4]) {
            const user = maps.users?.[match[4]];
            html = '<span class="mention mention-user">@' + escapeHTML(user?.name || user || match[4]) + '</span>';
        } else if (match[5]) {
            const role = maps.roles?.[match[5]];
            html = '<span class="mention mention-role" style="--mention-color:' + (role?.color || '#e87979') + '">@' + escapeHTML(role?.name || match[5]) + '</span>';
        } else if (match[6]) {
            html = '<span class="mention mention-channel">#' + escapeHTML(maps.channels?.[match[6]] || match[6]) + '</span>';
        }
        const key = '\uE100' + tokens.length + '\uE101';
        tokens.push(html);
        return key;
    });
    return renderMarkdown(plain).replace(/\uE100(\d+)\uE101/g, (_, index) => tokens[Number(index)] || '');
}
function renderEmbed(embed, maps) {
    const data = typeof embed?.toJSON === 'function' ? embed.toJSON() : (embed?.data || embed || {});
    const color = typeof data.color === 'number'
        ? `#${data.color.toString(16).padStart(6, '0')}`
        : '#5865f2';

    const author = data.author?.name
        ? `<div class="embed-author">${renderDiscordText(data.author.name, maps)}</div>`
        : '';
    const title = data.title
        ? `<div class="embed-title">${renderDiscordText(data.title, maps)}</div>`
        : '';
    const url = data.url ? safeUrl(data.url) : '';
    const titleHTML = title && url ? `<a href="${url}" target="_blank" rel="noreferrer" class="embed-title-link">${title}</a>` : title;
    const description = data.description
        ? `<div class="embed-description">${renderDiscordText(data.description, maps)}</div>`
        : '';

    const fields = Array.isArray(data.fields) ? data.fields.map(field => `
        <div class="embed-field ${field.inline ? 'inline' : ''}">
            <div class="embed-field-name">${renderDiscordText(field.name || '', maps)}</div>
            <div class="embed-field-value">${renderDiscordText(field.value || '', maps)}</div>
        </div>`).join('') : '';

    const thumbnail = data.thumbnail?.url
        ? `<img class="embed-thumb" src="${safeUrl(data.thumbnail.url)}" alt="">`
        : '';
    const image = data.image?.url
        ? `<img class="embed-image" src="${safeUrl(data.image.url)}" alt="">`
        : '';
    const footer = data.footer?.text
        ? `<div class="embed-footer">${renderDiscordText(data.footer.text, maps)}</div>`
        : '';

    return `<div class="discord-embed" style="--embed-color:${color}">
        <div class="embed-main">
            ${author}${titleHTML}${description}
            ${fields ? `<div class="embed-fields">${fields}</div>` : ''}
            ${image}
            ${footer}
        </div>
        ${thumbnail}
    </div>`;
}

async function buildMentionMaps(channel, messages) {
    const guild = channel.guild;
    const users = {};
    const roles = {};
    const channels = {};

    for (const [id, role] of guild.roles.cache) {
        roles[id] = {
            name: role.name,
            color: role.hexColor && role.hexColor !== '#000000' ? role.hexColor : '#e87979'
        };
    }
    for (const [id, ch] of guild.channels.cache) channels[id] = ch.name;

    const ids = new Set();
    for (const message of messages) {
        ids.add(message.author.id);
        const content = message.content || '';
        for (const match of content.matchAll(/<@!?(\d+)>/g)) ids.add(match[1]);
        for (const mention of message.mentions?.users?.keys?.() || []) ids.add(mention);
    }

    await Promise.all([...ids].map(async id => {
        const member = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
        const displayName = member?.displayName || member?.user?.globalName || member?.user?.username || id;
        const memberRoles = member?.roles?.cache
            ?.filter(role => role.id !== guild.id)
            ?.sort((a, b) => b.position - a.position) || [];
        const colorRole = memberRoles.find(role => (role.color && role.hexColor !== '#000000') || role.colors?.primaryColor || role.colors?.secondaryColor || role.colors?.tertiaryColor);
        const iconRole = memberRoles.find(role => role.icon);
        const toHex = value => typeof value === 'number' && value > 0 ? '#' + value.toString(16).padStart(6, '0').slice(-6) : null;
        const primary = toHex(colorRole?.colors?.primaryColor) || colorRole?.hexColor || '#e87979';
        const secondary = toHex(colorRole?.colors?.secondaryColor);
        const tertiary = toHex(colorRole?.colors?.tertiaryColor);
        const gradient = secondary ? 'linear-gradient(90deg,' + primary + ',' + secondary + (tertiary ? ',' + tertiary : '') + ')' : null;
        const user = member?.user;
        const primaryGuild = user?.primaryGuild || user?.primary_guild || null;
        const serverTagEnabled = primaryGuild?.identityEnabled === true || primaryGuild?.identity_enabled === true;
        const serverTag = serverTagEnabled ? String(primaryGuild?.tag || '').trim().slice(0, 4) : '';
        const tagGuildId = primaryGuild?.identityGuildId || primaryGuild?.identity_guild_id;
        const tagBadgeHash = primaryGuild?.badge;
        const serverTagBadge = serverTag && /^\\d+$/.test(String(tagGuildId || '')) && /^[a-zA-Z0-9_]+$/.test(String(tagBadgeHash || ''))
            ? 'https://cdn.discordapp.com/guild-tag-badges/' + tagGuildId + '/' + tagBadgeHash + '.png?size=32'
            : null;
        users[id] = {
            name: displayName,
            color: primary,
            gradient,
            roleIcon: iconRole?.iconURL?.({ size: 64, extension: 'png' }) || null,
            serverTag,
            serverTagBadge
        };
    }));

    return { users, roles, channels };
}

async function createCustomTranscript(channel, info = {}) {
    const messages = [];
    let lastId;

    while (true) {
        const options = { limit: 100 };
        if (lastId) options.before = lastId;
        const batch = await channel.messages.fetch(options);
        if (!batch.size) break;
        messages.push(...batch.values());
        lastId = batch.last().id;
        if (batch.size < 100) break;
    }
    messages.reverse();

    const maps = await buildMentionMaps(channel, messages);
    const guild = channel.guild;
    const ownerName = info.owner || 'غير معروف';
    const claimedName = info.claimedBy || 'لم يتم الاستلام';

    const messageById = new Map(messages.map(message => [message.id, message]));
    const messageHTML = messages.map(message => {
        const avatar = message.author.displayAvatarURL({ extension: 'png', size: 128 });
        const userData = maps.users?.[message.author.id] || {};
        const username = escapeHTML(userData.name || message.member?.displayName || message.author.globalName || message.author.username);
        const tag = escapeHTML(message.author.username);
        const content = renderDiscordText(message.content || '', maps);
        const referencedMessage = message.reference?.messageId ? messageById.get(message.reference.messageId) : null;
        const replyHTML = message.reference?.messageId ? (referencedMessage
            ? `<a class="reply-preview" href="#msg-${escapeHTML(referencedMessage.id)}"><span class="reply-mark">↪</span><b>${escapeHTML(maps.users?.[referencedMessage.author.id]?.name || referencedMessage.author.username)}</b><span>${escapeHTML((referencedMessage.content || 'مرفق / Embed').slice(0, 180))}</span></a>`
            : `<div class="reply-preview unavailable"><span class="reply-mark">↪</span> رسالة مقتبس منها غير موجودة في سجل التذكرة</div>`) : '';
        const memberColor = userData.color || '#e87979';
        const memberGradient = userData.gradient || 'none';
        const roleIcon = userData.roleIcon
            ? `<img class="role-icon" src="${safeUrl(userData.roleIcon)}" alt="" title="Role icon">`
            : '';
        const serverTag = userData.serverTag
            ? `<span class="server-tag" title="Discord Server Tag">${userData.serverTagBadge ? `<img class="server-tag-icon" src="${safeUrl(userData.serverTagBadge)}" alt="">` : ''}<span>${escapeHTML(userData.serverTag)}</span></span>`
            : '';
        const time = formatTime(message.createdAt);
        let attachments = '';

        if (message.attachments.size) {
            attachments = `<div class="attachments">${[...message.attachments.values()].map(file => {
                const url = safeUrl(file.url);
                const name = escapeHTML(file.name || 'Attachment');
                if (file.contentType?.startsWith('image/')) {
                    return `<a href="${url}" target="_blank" rel="noreferrer"><img class="attachment-image" src="${url}" alt="${name}"></a>`;
                }
                return `<a class="attachment-file" href="${url}" target="_blank" rel="noreferrer">📎 ${name}</a>`;
            }).join('')}</div>`;
        }

        const embeds = message.embeds?.length
            ? `<div class="message-embeds">${message.embeds.map(embed => renderEmbed(embed, maps)).join('')}</div>`
            : '';

        const edited = message.editedAt ? `<span class="edited-indicator" title="آخر تعديل: ${escapeHTML(formatTime(message.editedAt))}">(تم التعديل)</span>` : '';
        return `<article class="message" id="msg-${escapeHTML(message.id)}" data-author="${escapeHTML(message.author.id)}">
            <img class="avatar" src="${safeUrl(avatar)}" alt="">
            <div class="message-content">
                <div class="message-header">
                    <span class="username" style="--name-color:${memberColor};--name-gradient:${memberGradient}"><span>${username}</span></span>
                    ${serverTag}
                    ${roleIcon}
                    <span class="tag">@${tag}</span>
                    <time>${time}</time>
                </div>
                ${replyHTML}
                ${content ? `<div class="text">${content}</div>` : ''}
                ${edited}
                ${attachments}
                ${embeds}
            </div>
        </article>`;
    }).join('');

    const guildIcon = guild.iconURL({ extension: 'png', size: 128 }) || '';
    const guildName = escapeHTML(guild.name || 'Discord Server');
    const deletedMessages = Array.isArray(info.deletedMessages) ? info.deletedMessages : [];
    const deletedHTML = deletedMessages.length ? `<section class="deleted-panel"><b>🗑️ تم اكتشاف رسائل محذوفة (${deletedMessages.length})</b>${deletedMessages.map(item => {
        const deletedTime = item.deletedAt || item.time || null;
        const content = item.content ? renderDiscordText(item.content, maps) : '<em>محتوى الرسالة غير متاح وقت الحذف (قد تكون اتحذفت قبل بدء التسجيل)</em>';
        const files = Array.isArray(item.attachments) && item.attachments.length
            ? '<div class="deleted-attachments">' + item.attachments.map(file => {
                const url = file.url ? safeUrl(file.url) : '#';
                return file.url
                    ? `<a class="deleted-file" href="${url}" target="_blank" rel="noreferrer">📎 ${escapeHTML(file.name || 'مرفق محذوف')}</a>`
                    : `<span class="deleted-file">📎 ${escapeHTML(file.name || 'مرفق محذوف')}</span>`;
            }).join('') + '</div>'
            : '';
        return `<div class="deleted-item"><div class="deleted-meta"><span class="deleted-label">DELETED</span><b>${escapeHTML(item.author || 'عضو غير معروف')}</b><time>${deletedTime ? escapeHTML(formatTime(deletedTime)) : 'وقت غير معروف'}</time></div><p>${content}</p>${files}</div>`;
    }).join('')}</section>` : '';
    const timelineItems = [
        { label: 'إنشاء قناة التذكرة', date: channel.createdAt },
        { label: 'أول رسالة', date: messages[0]?.createdAt },
        { label: 'آخر رسالة', date: messages[messages.length - 1]?.createdAt },
        { label: 'إغلاق التذكرة', date: info.closedAt ? new Date(info.closedAt) : null }
    ].filter(item => item.date && !Number.isNaN(new Date(item.date).getTime()));
    const timelineHTML = timelineItems.map(item => `<div class="timeline-item"><i></i><span>${escapeHTML(item.label)}</span><time>${escapeHTML(formatTime(item.date))}</time></div>`).join('');

    const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>Ticket ${escapeHTML(info.ticketNumber || '0000')} • Transcript</title>
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}button:focus,button:focus-visible{outline:none;box-shadow:none}
:root{color-scheme:dark;--glass:rgba(255,255,255,.055);--glass-border:rgba(255,255,255,.13);--red:#e34b58}
body{margin:0;background:radial-gradient(ellipse at 12% 0%,rgba(150,12,30,.25),transparent 38%),radial-gradient(ellipse at 90% 24%,rgba(95,0,16,.2),transparent 35%),#08090d;color:#eee;font-family:Arial,"Segoe UI",Tahoma,sans-serif;min-height:100vh}
body:before{content:"";position:fixed;inset:0;background:linear-gradient(120deg,rgba(255,255,255,.025),transparent 38%,rgba(255,30,55,.025));pointer-events:none}
.wrap{position:relative;max-width:1180px;margin:auto;padding:28px 18px 48px}
.hero,.messages{background:linear-gradient(135deg,rgba(255,255,255,.085),rgba(255,255,255,.025) 48%,rgba(120,0,20,.10));backdrop-filter:blur(26px) saturate(155%);-webkit-backdrop-filter:blur(26px) saturate(155%);border:1px solid var(--glass-border);box-shadow:0 22px 70px rgba(0,0,0,.42),inset 0 1px rgba(255,255,255,.12)}
.hero{border-radius:28px;padding:25px;margin-bottom:18px;position:relative;overflow:hidden}.hero:before,.messages:before{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(125deg,rgba(255,255,255,.07),transparent 30%,transparent 70%,rgba(255,55,75,.035))}
.brand{display:flex;align-items:center;gap:14px}.logo{width:62px;height:62px;border-radius:20px;background:linear-gradient(145deg,rgba(190,20,42,.42),rgba(255,255,255,.06));border:1px solid rgba(255,130,145,.3);display:grid;place-items:center;font-size:30px;box-shadow:inset 0 1px rgba(255,255,255,.2),0 8px 28px rgba(120,0,20,.2)}.title{font-size:27px;font-weight:900;color:#ff6876;text-shadow:0 0 24px rgba(255,50,70,.2)}.sub{color:#aaa;margin-top:5px;font-size:13px}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:22px}.card{background:rgba(255,255,255,.045);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.09);border-radius:19px;padding:16px;min-width:0;box-shadow:inset 0 1px rgba(255,255,255,.09),0 8px 25px rgba(0,0,0,.12)}.label{font-size:11px;color:#a0a0a8;margin-bottom:8px}.value{font-weight:800;color:#ff8790;overflow-wrap:anywhere;line-height:1.55}
.summary{margin-top:12px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.085);border-radius:19px;padding:15px;backdrop-filter:blur(16px)}.summary-title{font-weight:900;color:#ff6876;margin-bottom:9px}.summary-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;color:#b9bac0;font-size:13px}.summary-grid b{color:#eee}
.messages{position:relative;border-radius:25px;overflow:hidden}.message{display:flex;direction:ltr;text-align:left;gap:13px;padding:17px 19px;border-bottom:1px solid rgba(255,255,255,.065);position:relative;transition:background .2s}.message:hover{background:rgba(255,70,90,.075)}.avatar{width:44px;height:44px;border-radius:16px;object-fit:cover;flex:none;border:1px solid rgba(255,255,255,.16);box-shadow:0 5px 18px rgba(0,0,0,.25)}.message-content{min-width:0;flex:1;text-align:left}.message-header{display:flex;direction:ltr;text-align:left;align-items:center;gap:9px;flex-wrap:wrap;margin-bottom:6px}.username{display:inline-flex;align-items:center;gap:6px;font-weight:900;color:var(--name-color,#ff8790)}.username>span{background:var(--name-gradient,none);background-clip:text;-webkit-background-clip:text;color:var(--name-color,#ff8790);-webkit-text-fill-color:transparent}.role-icon{width:17px;height:17px;object-fit:contain;filter:drop-shadow(0 1px 4px rgba(255,255,255,.18))}.server-tag{display:inline-flex;direction:ltr;align-items:center;justify-content:center;gap:4px;min-height:20px;padding:2px 7px;border-radius:6px;background:#2b2d31;border:1px solid rgba(255,255,255,.08);color:#f2f3f5;font-size:10px;font-weight:800;line-height:1;letter-spacing:.35px;white-space:nowrap;vertical-align:middle}.server-tag-icon{width:13px;height:13px;object-fit:contain;flex:none}.role-icon{width:17px;height:17px;object-fit:contain;flex:none;filter:drop-shadow(0 1px 4px rgba(255,255,255,.18))}.tag{font-size:12px;color:#85858e;direction:ltr}.message-header time{font-size:11px;color:#777984}.text{font-size:14px;line-height:1.8;color:#e4e4e8;white-space:normal;text-align:left;direction:auto;overflow-wrap:anywhere}.text strong{font-weight:800;color:#fff}.text em{font-style:italic}.text u{text-decoration:underline;text-underline-offset:3px}.text del{text-decoration:line-through;color:#a6a6ad}.inline-code{font-family:Consolas,monospace;background:rgba(0,0,0,.35);color:#ffb0b8;padding:2px 5px;border-radius:5px;font-size:.92em}.code-block{direction:ltr;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;background:rgba(0,0,0,.38);border:1px solid rgba(255,255,255,.09);border-radius:9px;padding:11px;margin:8px 0;font:12px/1.6 Consolas,monospace;color:#e6e6eb}.md-heading{font-weight:900;color:#fff;margin:8px 0 4px}.md-h1{font-size:1.3em}.md-h2{font-size:1.15em}.md-h3{font-size:1.05em}.md-quote{border-left:3px solid #e34b58;padding:2px 10px;margin:5px 0;color:#b8b8c0}.spoiler{background:#444;color:transparent;border-radius:4px;padding:0 3px;cursor:pointer}.spoiler:hover{color:#fff}.message-link{color:#9bbcff;text-decoration:none}.message-link:hover{text-decoration:underline}.custom-emoji{width:1.45em;height:1.45em;object-fit:contain;vertical-align:-.35em;margin:0 .08em}.mention{display:inline-block;border-radius:6px;padding:0 5px;font-weight:700;background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.07)}.mention-user{color:#ff9ba5;background:rgba(220,45,65,.13)}.mention-role{color:var(--mention-color);background:color-mix(in srgb,var(--mention-color) 15%,transparent)}.mention-channel{color:#b8a5ff;background:rgba(140,110,255,.12)}
.attachments{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.attachment-image{max-width:430px;max-height:390px;border-radius:15px;border:1px solid rgba(255,130,145,.25);display:block;box-shadow:0 10px 30px rgba(0,0,0,.2)}.attachment-file{background:rgba(255,255,255,.06);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.1);padding:8px 12px;border-radius:12px;color:#ff929b;text-decoration:none}
.message-embeds{display:flex;flex-direction:column;gap:10px;margin-top:11px}.discord-embed{display:flex;direction:ltr;background:#1b1d21;border-radius:8px;border-left:4px solid var(--embed-color);padding:12px;gap:12px;max-width:760px;box-shadow:0 5px 20px rgba(0,0,0,.18)}.embed-main{min-width:0;flex:1;text-align:left}.embed-author{font-size:12px;color:#ddd;font-weight:700;margin-bottom:7px}.embed-title,.embed-title-link{font-size:16px;color:#fff;font-weight:800;text-decoration:none;margin-bottom:7px}.embed-description{font-size:13px;color:#dcdee1;line-height:1.55;white-space:normal}.embed-fields{display:grid;grid-template-columns:1fr;gap:9px;margin-top:11px}.embed-field.inline{display:inline-block;width:31%;vertical-align:top;margin-right:2%}.embed-field-name{font-size:12px;font-weight:800;color:#fff;margin-bottom:3px}.embed-field-value{font-size:12px;color:#c9cbd0;line-height:1.5;white-space:normal}.embed-image{display:block;max-width:100%;max-height:330px;border-radius:7px;margin-top:11px}.embed-thumb{width:80px;height:80px;object-fit:cover;border-radius:7px;flex:none}.embed-footer{border-top:1px solid rgba(255,255,255,.07);margin-top:11px;padding-top:8px;color:#9a9ca2;font-size:11px}
.footer{text-align:center;color:#777984;padding:22px 0 0;font-size:12px}.footer b{color:#ff6876}
.toolbar{display:flex;gap:9px;flex-wrap:wrap;margin:0 0 14px;position:relative;z-index:1}.toolbar input{flex:1;min-width:180px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.13);border-radius:12px;padding:11px 14px;color:#fff;outline:none}.tool-btn{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.13);border-radius:12px;color:#eee;padding:10px 14px;cursor:pointer}.tool-btn:hover{background:rgba(227,75,88,.2)}.reply-preview{display:flex;align-items:center;gap:8px;max-width:700px;margin:3px 0 8px;padding:7px 10px;border-left:3px solid #777;border-radius:5px;background:rgba(255,255,255,.045);color:#aeb0b7;text-decoration:none;font-size:12px;overflow:hidden}.reply-preview b{color:#ff9aa4;flex:none}.reply-preview span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.reply-preview.unavailable{opacity:.65}.reply-mark{font-size:16px}.edited-indicator{display:block;color:#85858e;font-size:10px;margin-top:4px}.timeline,.deleted-panel{position:relative;margin:12px 0;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.085);border-radius:18px;padding:15px}.timeline-title,.deleted-panel>b{display:block;color:#ff8790;font-weight:900;margin-bottom:12px}.timeline-item{display:flex;align-items:center;gap:10px;padding:6px 0;color:#c8c8ce;font-size:12px}.timeline-item i{width:7px;height:7px;border-radius:50%;background:#e34b58;box-shadow:0 0 10px #e34b5870}.timeline-item time{margin-left:auto;color:#85858e}.deleted-item{border-top:1px solid #ffffff12;padding:9px 0;font-size:12px}.deleted-item time{margin-left:auto;color:#888}.deleted-meta{display:flex;align-items:center;gap:9px;flex-wrap:wrap;color:#b9bac0;font-size:11px}.deleted-meta>span{color:#e87979;font-weight:800}.deleted-meta .deleted-label{display:inline-flex;align-items:center;padding:3px 8px;border-radius:6px;background:rgba(220,35,55,.16);border:1px solid rgba(255,55,75,.55);color:#ff4058;font-size:10px;font-weight:900;letter-spacing:.8px;text-shadow:0 0 12px rgba(255,40,65,.25)}.deleted-meta b{color:#ff9aa4}.deleted-attachments{display:flex;flex-wrap:wrap;gap:7px;margin-top:8px}.deleted-file{display:inline-block;color:#ff929b;text-decoration:none;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);padding:5px 9px;border-radius:8px;font-size:11px}.deleted-item p{margin:5px 0;color:#ddd}.light-mode{color-scheme:light;background:#eef0f5;color:#222}.light-mode:before{opacity:.15}.light-mode .hero,.light-mode .messages,.light-mode .card,.light-mode .summary,.light-mode .timeline,.light-mode .deleted-panel{background:rgba(255,255,255,.82);border-color:#00000018;box-shadow:0 12px 35px #27304418}.light-mode .text,.light-mode .summary-grid,.light-mode .timeline-item,.light-mode .deleted-item p{color:#30323a}.light-mode .tag,.light-mode .message-header time,.light-mode .label{color:#737782}.light-mode .message{border-color:#00000010}.light-mode .message:hover{background:#e34b5810}.light-mode .toolbar input,.light-mode .tool-btn{color:#222;background:#fff;border-color:#00000020}.light-mode .discord-embed{background:#e5e7eb}.light-mode .embed-title,.light-mode .embed-field-name{color:#202127}.lightbox{display:none;position:fixed;inset:0;z-index:9999;background:#050609ed;align-items:center;justify-content:center;padding:20px}.lightbox.open{display:flex}.lightbox img{max-width:95vw;max-height:90vh;object-fit:contain;border-radius:12px}.lightbox button{position:absolute;top:18px;right:20px;background:#ffffff20;border:1px solid #ffffff40;color:white;border-radius:50%;width:40px;height:40px;font-size:22px;cursor:pointer}

/* Theme readability, motion and interaction polish */
.hero,.messages,.card,.summary,.timeline,.deleted-panel,.message,.tool-btn,.attachment-image,.attachment-file,.discord-embed{transition:background-color .28s ease,border-color .28s ease,color .28s ease,box-shadow .28s ease,transform .22s ease,opacity .28s ease}
.hero,.timeline,.deleted-panel,.summary,.card{animation:transcriptRise .65s cubic-bezier(.2,.75,.25,1) both}
.cards .card:nth-child(2){animation-delay:.07s}.cards .card:nth-child(3){animation-delay:.14s}.cards .card:nth-child(4){animation-delay:.21s}
.message{animation:messageReveal .45s ease both}
.message:nth-child(2){animation-delay:.025s}.message:nth-child(3){animation-delay:.05s}.message:nth-child(4){animation-delay:.075s}.message:nth-child(5){animation-delay:.1s}
.tool-btn{position:relative;overflow:hidden;transition:transform .16s ease,background .2s ease,border-color .2s ease,box-shadow .2s ease}
.tool-btn:hover{transform:translateY(-2px);box-shadow:0 7px 18px rgba(227,75,88,.18)}
.tool-btn:active,.lightbox button:active{transform:scale(.93);box-shadow:inset 0 2px 7px rgba(0,0,0,.2)}
.lightbox button{transition:transform .16s ease,background .2s ease}
.attachment-image,.embed-image,.embed-thumb{transition:transform .22s ease,filter .22s ease}
.attachment-image:hover,.embed-image:hover,.embed-thumb:hover{transform:scale(1.015);filter:brightness(1.06)}
.reply-preview{transition:background .2s ease,transform .2s ease}.reply-preview:hover{background:rgba(227,75,88,.13);transform:translateX(-3px)}
.light-mode{background:radial-gradient(ellipse at 12% 0%,#ffe1e5,transparent 42%),radial-gradient(ellipse at 90% 24%,#e5e9ff,transparent 38%),#f1f3f8;color:#252833}
.light-mode:before{opacity:.12}
.light-mode .hero,.light-mode .messages{background:rgba(255,255,255,.88);border-color:#d9dce5;box-shadow:0 18px 48px rgba(35,42,60,.10),inset 0 1px #fff}
.light-mode .hero:before,.light-mode .messages:before{opacity:.25}
.light-mode .title,.light-mode .summary-title,.light-mode .timeline-title,.light-mode .deleted-panel>b{color:#c52e43;text-shadow:none}
.light-mode .sub,.light-mode .label,.light-mode .tag,.light-mode .message-header time,.light-mode .footer,.light-mode .footer span{color:#6b7080}
.light-mode .card,.light-mode .summary,.light-mode .timeline,.light-mode .deleted-panel{background:rgba(255,255,255,.78);border-color:#e0e2e9;box-shadow:0 6px 20px rgba(30,40,60,.055)}
.light-mode .value{color:#a92338}
.light-mode .summary-grid,.light-mode .timeline-item,.light-mode .deleted-item p{color:#343846}
.light-mode .summary-grid b{color:#202432}
.light-mode .message{border-color:#e6e7ed}
.light-mode .message:hover{background:#fff0f2}
.light-mode .text{color:#303440}
.light-mode .text strong,.light-mode .md-heading{color:#171b26}
.light-mode .md-quote{color:#555b69;border-left-color:#c52e43}
.light-mode .inline-code,.light-mode .code-block{background:#eceef3;border-color:#d9dce5;color:#8e2638}
.light-mode .code-block{color:#303440}
.light-mode .spoiler{background:#626878}
.light-mode .message-link{color:#315fae}
.light-mode .mention{border-color:#dfe1e8}
.light-mode .mention-user{color:#a92338;background:#fce8eb}
.light-mode .mention-channel{color:#6548b5;background:#eee9ff}
.light-mode .attachment-file{background:#f6e9ec;border-color:#edcbd1;color:#a92338}
.light-mode .discord-embed{background:#f0f1f5;border:1px solid #dfe1e8;border-left:4px solid var(--embed-color);box-shadow:0 4px 14px rgba(30,40,60,.06)}
.light-mode .embed-author,.light-mode .embed-description,.light-mode .embed-field-value{color:#454a57}
.light-mode .embed-title,.light-mode .embed-title-link,.light-mode .embed-field-name{color:#202432}
.light-mode .embed-footer{border-color:#dfe1e8;color:#737887}
.light-mode .reply-preview{background:#f1f2f6;border-color:#dfe1e8;color:#5b6070}
.light-mode .reply-preview b{color:#a92338}
.light-mode .edited-indicator{color:#777c89}
.light-mode .deleted-item{border-color:#e4e5eb}.light-mode .deleted-meta{color:#555b69}.light-mode .deleted-meta>span{color:#a92338}.light-mode .deleted-meta .deleted-label{color:#c51f38;background:#ffe5e9;border-color:#f0a8b3;text-shadow:none}.light-mode .deleted-meta b{color:#a92338}.light-mode .deleted-file{color:#a92338;background:#f6e9ec;border-color:#edcbd1}
.light-mode .timeline-item time{color:#737887}
.light-mode .tool-btn{background:#fff;color:#303440;border-color:#d8dbe4}
.light-mode .tool-btn:hover{background:#fff0f2;border-color:#e7aab4}
.light-mode .server-tag{background:#e1e3e9;border-color:#d0d3dc;color:#303440}
.light-mode .logo{background:linear-gradient(145deg,#ffe2e6,#fff);border-color:#efc1c9;box-shadow:0 8px 22px #a9233818}
@keyframes transcriptRise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:translateY(0)}}
@keyframes messageReveal{from{opacity:0;transform:translateY(9px)}to{opacity:1;transform:translateY(0)}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important;transition-duration:.01ms!important}}

@media(max-width:800px){.cards{grid-template-columns:repeat(2,1fr)}.summary-grid{grid-template-columns:1fr 1fr}.embed-field.inline{width:100%;margin:0}}
@media(max-width:520px){.wrap{padding:14px 10px 30px}.cards{grid-template-columns:1fr 1fr;gap:8px}.hero{padding:18px}.message{padding:13px 12px}.avatar{width:37px;height:37px}.title{font-size:21px}.summary-grid{grid-template-columns:1fr}.discord-embed{max-width:100%}.embed-thumb{width:60px;height:60px}}
</style>
</head>
<body>
<div class="wrap">
<section class="hero">
    <div class="brand">${guildIcon ? `<img class="logo" src="${safeUrl(guildIcon)}" alt="">` : '<div class="logo">🎟️</div>'}<div><div class="title">${guildName}</div><div class="sub">Ticket Transcript • ${escapeHTML(channel.name)} • سجل كامل للتذكرة</div></div></div>
    <div class="cards">
        <div class="card"><div class="label">🎟️ رقم التذكرة</div><div class="value">${escapeHTML(info.ticketNumber || '0000')}</div></div>
        <div class="card"><div class="label">👤 صاحب التذكرة</div><div class="value">${escapeHTML(ownerName)}</div></div>
        <div class="card"><div class="label">📁 القسم</div><div class="value">${escapeHTML(info.type || 'غير معروف')}</div></div>
        <div class="card"><div class="label">📌 المسؤول</div><div class="value">${escapeHTML(claimedName)}</div></div>
    </div>
    <div class="summary">
        <div class="summary-title">📋 ملخص التذكرة</div>
        <div class="summary-grid">
            <div>فتح بواسطة: <b>${escapeHTML(await resolveMemberName(guild, info.openedBy))}</b></div>
            <div>أغلقت بواسطة: <b>${escapeHTML(await resolveMemberName(guild, info.closedBy))}</b></div>
            <div>حذفت بواسطة: <b>${escapeHTML(await resolveMemberName(guild, info.deletedBy))}</b></div>
            <div>سبب الإغلاق: <b>${escapeHTML(info.closeReason || 'غير محدد')}</b></div>
            <div>القناة: <b>#${escapeHTML(channel.name)}</b></div>
            <div>عدد الرسائل: <b>${messages.length}</b></div>
        </div>
    </div>
</section>
${timelineHTML ? `<section class="timeline"><div class="timeline-title">🕒 Ticket Timeline</div>${timelineHTML}</section>` : ''}
${deletedHTML}
<div class="toolbar"><button class="tool-btn" id="themeToggle" type="button">☀️ / 🌙 المظهر</button></div>
<section class="messages">${messageHTML || '<div style="padding:30px;text-align:center;color:#777">لا توجد رسائل في التذكرة.</div>'}</section>
<div class="lightbox" id="imageLightbox" role="dialog" aria-modal="true"><button type="button" id="closeLightbox" aria-label="إغلاق">×</button><img id="lightboxImage" alt="Preview"></div>
<div class="footer"><b>Elsisy Community</b> • Ticket System • Cairo Time</div>
</div>
<script>
(() => {
 const theme = document.getElementById('themeToggle');
 theme?.addEventListener('click', () => document.body.classList.toggle('light-mode'));
 const box = document.getElementById('imageLightbox'); const preview = document.getElementById('lightboxImage');
 document.querySelectorAll('.attachment-image,.embed-image,.embed-thumb').forEach(img => { img.style.cursor = 'zoom-in'; img.addEventListener('click', event => { event.preventDefault(); preview.src = img.src; box.classList.add('open'); }); });
 const close = () => { box.classList.remove('open'); preview.src = ''; };
 document.getElementById('closeLightbox')?.addEventListener('click', close);
 box?.addEventListener('click', event => { if (event.target === box) close(); });
 document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
})();
</script>
</body>
</html>`;

    return new AttachmentBuilder(Buffer.from(html, 'utf8'), {
        name: `${info.ticketNumber || 'ticket'}-transcript.html`
    });
}

async function resolveMemberName(guild, id) {
    if (!id) return '—';
    const member = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
    return member?.displayName || member?.user?.globalName || member?.user?.username || id;
}

module.exports = { createCustomTranscript };
