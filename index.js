const {
    Client,
    GatewayIntentBits,
    SlashCommandBuilder,
    REST,
    Routes,
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    UserSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
    PermissionsBitField,
    ChannelType,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    Partials
} = require('discord.js');

const { createCustomTranscript } = require('./transcript');
require('dotenv').config();
const fs = require('fs');

const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    partials: [Partials.Message, Partials.Channel]
});

// JSON files stored in the bot's working directory.
const counterFile = './ticket-counter.json';
const dataFile = './ticket-data.json';
const banner = 'https://cdn.discordapp.com/attachments/1469082883498184899/1576291443205480508/file_000000000eb8821085b6a371a2407c35.png?ex=6b0c634e&is=6b0b11ce&hm=3ca77c27ac08b189e18c77b171ad73e4fa937d6d21491697dd093481dad1348f&';

const tickets = {
    other: { name: 'تقديم علي Editor Team', emoji: '✂️', category: process.env.CATEGORY_OTHER, role: process.env.ROLE_OTHER },
    report: { name: 'شكاوي', emoji: '⚠️', category: process.env.CATEGORY_REPORT, role: process.env.ROLE_REPORT },
    support: { name: 'دعم فني', emoji: '🖥️', category: process.env.CATEGORY_SUPPORT, role: process.env.ROLE_SUPPORT },
    management: { name: 'تقديم علي Mod Kick', emoji: '<:Kick:1529200674783629433>', category: process.env.CATEGORY_MANAGEMENT, role: process.env.ROLE_MANAGEMENT }
};

const staffRoles = () => [process.env.STAFF_ROLE_1, process.env.STAFF_ROLE_2].filter(Boolean);

function readJSON(file, fallback = {}) {
    try {
        if (!fs.existsSync(file)) return fallback;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { return fallback; }
}

function writeJSON(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

const ticketData = readJSON(dataFile, {});

function saveTicketData() { writeJSON(dataFile, ticketData); }

// Discord silently allows only ~2 channel renames per 10 minutes per channel. Every
// rename in the bot goes through one queue per channel so hitting that limit never
// breaks an action: the newest requested name wins, short waits are absorbed, and a
// long wait is retried in the background instead of throwing.
const renameQueue = new Map();

// Keep Arabic letters, English letters, digits, underscore and hyphen. A run of
// anything else collapses to a single hyphen, and the edges are trimmed.
function sanitizeTicketName(input) {
    return String(input || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-zA-Z0-9\u0600-\u06FF_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
}

// Open tickets keep the ticket_ prefix and closed tickets keep Closed-Climed-, so the
// ticket state is still readable from the channel name after any number of renames.
function ticketChannelName(data, label) {
    const number = String(data?.number || '0000');
    const clean = sanitizeTicketName(label) || 'ticket';
    const closed = data?.status === 'مغلقة' || /^Closed-/i.test(data?.currentName || '');
    return (closed ? `Closed-Climed-${number}-${clean}` : `ticket_${number}_${clean}`).slice(0, 100);
}

function isRateLimitError(error) {
    const retryAfter = Number(error?.rawError?.retry_after ?? error?.retryAfter ?? 0);
    const limited = error?.status === 429 || error?.httpStatus === 429 || error?.code === 20028 || retryAfter > 0;
    return { limited, retryAfter };
}

async function attemptRename(channel, target, reason) {
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            await channel.setName(target, reason);
            return { ok: true, name: target, retryAfter: 0 };
        } catch (error) {
            const { limited, retryAfter } = isRateLimitError(error);
            if (!limited) return { ok: false, name: target, error, retryAfter: 0 };
            // Short cooldowns are worth waiting out; long ones would freeze the action.
            if (retryAfter > 120) return { ok: false, name: target, limited: true, retryAfter };
            await new Promise(resolve => setTimeout(resolve, Math.ceil(retryAfter * 1000) + 500));
        }
    }
    return { ok: false, name: target, limited: true, retryAfter: 0 };
}

function scheduleRenameRetry(channel, target, reason, retryAfter) {
    setTimeout(async () => {
        try {
            await channel.setName(target, reason);
            console.log('[RENAME] Delayed rename applied:', target);
        } catch (error) {
            console.error('[RENAME] Delayed rename failed:', error.message);
        }
    }, Math.ceil(retryAfter * 1000) + 1000);
}

function safeRename(channel, nextName, reason = 'Ticket rename') {
    const target = String(nextName).slice(0, 100);
    const state = renameQueue.get(channel.id) || { chain: Promise.resolve() };
    state.next = target;
    state.reason = reason;
    state.chain = state.chain.then(async () => {
        const wanted = state.next;
        const why = state.reason;
        const result = await attemptRename(channel, wanted, why);
        if (!result.ok && result.retryAfter > 120) {
            scheduleRenameRetry(channel, wanted, why, result.retryAfter);
            return { ...result, scheduled: true };
        }
        return result;
    });
    renameQueue.set(channel.id, state);
    const current = state.chain;
    return current.finally(() => {
        if (renameQueue.get(channel.id) === state && state.chain === current) renameQueue.delete(channel.id);
    });
}

function getTicketNumber() {
    const data = readJSON(counterFile, { counter: 1 });
    const number = Number(data.counter) || 1;
    writeJSON(counterFile, { counter: number + 1 });
    return number;
}

// Recover basic metadata for tickets created before storage was configured.
function recoverTicketData(channel) {
    if (!channel?.id || !channel?.guild) return null;
    if (ticketData[channel.id]) return ticketData[channel.id];

    const nameMatch = channel.name.match(/(?:ticket_|Closed-Climed-|ticket-|^)(\d+)/i)
        || channel.name.match(/(\d+)/);
    const number = nameMatch?.[1] || '0000';
    const parentId = channel.parentId;
    const typeEntry = Object.entries(tickets).find(([, type]) => type.category && type.category === parentId);
    const ownerOverwrite = channel.permissionOverwrites.cache.find(overwrite =>
        overwrite.type === 1 &&
        overwrite.id !== client.user?.id &&
        overwrite.allow.has(PermissionsBitField.Flags.ViewChannel) &&
        overwrite.allow.has(PermissionsBitField.Flags.SendMessages)
    );
    const ownerId = ownerOverwrite?.id || null;
    // Claim and close no longer rename the channel, so the name prefix is only a hint
    // for tickets created before that change. Closing denies SendMessages for the
    // owner, so the overwrite still tells us the state without reading the name.
    const ownerBlocked = Boolean(ownerOverwrite?.deny?.has(PermissionsBitField.Flags.SendMessages));
    const closed = ownerBlocked || /^Closed-/i.test(channel.name);

    const data = {
        number: String(number),
        type: typeEntry?.[0] || 'unknown',
        typeName: typeEntry?.[1]?.name || 'تذكرة قديمة',
        ownerId,
        openedBy: ownerId,
        claimedBy: null,
        status: closed ? 'مغلقة' : 'مفتوحة',
        channelMention: `<#${channel.id}>`,
        createdAt: channel.createdTimestamp || Date.now(),
        recovered: true
    };
    ticketData[channel.id] = data;
    saveTicketData();
    return data;
}

async function syncTicketCounter() {
    let maxNumber = 0;
    // The store is authoritative: a ticket that was renamed, deleted or never had its
    // number in the channel name must not make the counter start over.
    for (const stored of Object.values(ticketData)) {
        const storedNumber = Number(stored?.number);
        if (Number.isFinite(storedNumber)) maxNumber = Math.max(maxNumber, storedNumber);
    }
    for (const guild of client.guilds.cache.values()) {
        const channels = await guild.channels.fetch().catch(() => null);
        if (!channels) continue;
        for (const channel of channels.values()) {
            if (!channel?.isTextBased?.()) continue;
            const match = channel.name.match(/^(?:ticket_|Closed-Climed-|ticket-)(\d+)/i)
                || channel.name.match(/^(\d+)[_-]/);
            if (match) maxNumber = Math.max(maxNumber, Number(match[1]) || 0);
        }
    }
    const current = Number(readJSON(counterFile, { counter: 1 }).counter) || 1;
    if (current <= maxNumber) writeJSON(counterFile, { counter: maxNumber + 1 });
}

function isStaff(member) {
    return staffRoles().some(role => member?.roles?.cache?.has(role));
}

function isClaimedBy(member, channelId) {
    return ticketData[channelId]?.claimedBy === member.id;
}

function canManageTicket(member, channelId) {
    // Management is available to every configured Staff member.
    return isStaff(member);
}

function ticketNumber(channel) {
    return ticketData[channel.id]?.number || channel.name.match(/\d+/)?.[0] || '0000';
}

function getOwnerId(channel) {
    return ticketData[channel.id]?.ownerId || channel.permissionOverwrites.cache.find(o =>
        o.type === 1 && o.allow.has(PermissionsBitField.Flags.ViewChannel)
    )?.id;
}

function getTypeName(channel) {
    return ticketData[channel.id]?.typeName || 'غير معروف';
}

function baseLogEmbed(data) {
    const status = data.status || 'مفتوحة';
    return new EmbedBuilder()
        .setColor(status === 'مغلقة' ? '#ff4d4d' : status === 'معلقة' ? '#ffaa00' : '#584702')
        .setTitle('🎫 Ticket Log')
        .setDescription(`**${data.typeName || 'Ticket'}** • ${data.channelMention || 'غير معروف'}`)
        .addFields(
            { name: '🎟️ رقم التذكرة', value: `\`${data.number || '0000'}\``, inline: true },
            { name: '📁 القسم', value: data.typeName || 'غير معروف', inline: true },
            { name: '👤 صاحب التذكرة', value: data.ownerId ? `<@${data.ownerId}>` : 'غير معروف', inline: true },
            { name: '📥 فتح التذكرة', value: data.openedBy ? `<@${data.openedBy}>` : 'غير معروف', inline: true },
            { name: '📌 المستلم الحالي', value: data.claimedBy ? `<@${data.claimedBy}>` : 'لم يتم الاستلام', inline: true },
            { name: '📊 الحالة', value: data.status || 'مفتوحة', inline: true },
            { name: '🔒 الإغلاق', value: data.closedBy ? `<@${data.closedBy}>\n**السبب:** ${data.closeReason || 'غير محدد'}` : 'لم تُغلق بعد', inline: false },
            { name: '🗑️ الحذف', value: data.deletedBy ? `<@${data.deletedBy}>` : 'لم تُحذف بعد', inline: false }
        )
        .setTimestamp(new Date())
        .setFooter({ text: 'Elsisy Community • Ticket System' });
}

async function getLogChannel() {
    const guildId = process.env.LOG_GUILD_ID;
    const channelId = process.env.LOG_CHANNEL_ID;
    if (!guildId || !channelId) return null;
    try {
        const guild = await client.guilds.fetch(guildId);
        return await guild.channels.fetch(channelId);
    } catch (e) {
        console.error('Log channel error:', e.message);
        return null;
    }
}

async function updateTicketLog(channelId) {
    const data = ticketData[channelId];
    if (!data) return null;
    const logChannel = await getLogChannel();
    if (!logChannel?.isTextBased()) return null;

    const embed = baseLogEmbed(data);
    let message = null;
    if (data.logMessageId) {
        try { message = await logChannel.messages.fetch(data.logMessageId); } catch {}
    }

    if (message) await message.edit({ embeds: [embed] });
    else {
        message = await logChannel.send({ embeds: [embed] });
        data.logMessageId = message.id;
        saveTicketData();
    }
    return message;
}

async function getActionLogChannel() {
    const guildId = process.env.LOG_GUILD_ID;
    const channelId = process.env.ACTION_LOG_CHANNEL_ID;
    if (!guildId || !channelId) return null;
    try {
        const guild = await client.guilds.fetch(guildId);
        return await guild.channels.fetch(channelId);
    } catch (e) {
        console.error('Action log channel error:', e.message);
        return null;
    }
}

async function sendActionLog(channelId, action, actor, extraFields = []) {
    const data = ticketData[channelId];
    if (!data) return null;
    const logChannel = await getActionLogChannel();
    if (!logChannel?.isTextBased()) return null;

    const fields = [
        { name: '🎟️ رقم التذكرة', value: `\`${data.number || '0000'}\``, inline: true },
        { name: '👮 بواسطة', value: actor?.id ? `<@${actor.id}>` : 'غير معروف', inline: true },
        { name: '📁 القسم', value: data.typeName || 'غير معروف', inline: true },
        ...extraFields
    ];

    const embed = new EmbedBuilder()
        .setColor('#8B0000')
        .setTitle(`📋 ${action}`)
        .addFields(fields)
        .setTimestamp()
        .setFooter({ text: 'Elsisy Community • Ticket Actions' });

    return logChannel.send({ embeds: [embed] });
}

function managementRow(disabled = false) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId('ticket_management')
        .setPlaceholder('⚙️ اختر إجراء الإدارة')
        .setDisabled(disabled)
        .addOptions(
            { label: 'إضافة عضو', description: 'منح عضو صلاحية الدخول للتذكرة', value: 'add_member', emoji: '➕' },
            { label: 'حذف عضو', description: 'إزالة عضو من التذكرة', value: 'remove_member', emoji: '➖' },
            { label: 'تغيير اسم التذكرة', description: 'تعديل اسم قناة التذكرة', value: 'rename', emoji: '✏️' },
            { label: 'نقل التذكرة', description: 'نقل التذكرة إلى قسم آخر', value: 'move', emoji: '📂' },
            { label: 'إرسال تنبيه', description: 'تنبيه صاحب التذكرة داخل القناة', value: 'notify', emoji: '🔔' },
            { label: 'تغيير حالة التذكرة', description: 'تحديث حالة التذكرة', value: 'status', emoji: '📊' },
            { label: 'نقل المسؤول', description: 'تسليم التذكرة لمسؤول آخر', value: 'transfer', emoji: '👤' },
            { label: 'حذف التذكرة', description: 'حذف التذكرة', value: 'delete_ticket', emoji: '🗑️' }
        );
    return new ActionRowBuilder().addComponents(menu);
}

function ticketButtons(closed = false) {
    if (closed) {
        return new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('delete_ticket').setLabel('حذف التذكرة').setEmoji('🗑️').setStyle(ButtonStyle.Danger)
        );
    }
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('claim_ticket').setLabel('استلام').setEmoji('📌').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('close_ticket').setLabel('اغلاق').setEmoji('🔒').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('manage_ticket').setLabel('إدارة').setEmoji('⚙️').setStyle(ButtonStyle.Secondary)
    );
}

const panelEmbed = new EmbedBuilder()
    .setColor('#8B0000')
    .setTitle('📩 Elsisy Support Center')
    .setDescription(`**
## 🎟️ نظام التذاكر
### Elsisy مرحبًا بك في مركز الدعم الخاص بـ

يمكنك فتح التذاكر من هنا عن طريق الضغط على الزر المناسب حسب اختيارك.

### 🎫 تذكرة كيك
للتقديم على فريق المودات.

### 🛠️ دعم فني
لتقديم شكوى أو طلب مساعدة.

### ⚠️ شكاوي
لتقديم شكوى على أحد أعضاء السيرفر أو أحد أفراد الطاقم
━━━━━━━━━━━━━━━━━━━━━━━

### 📜 قوانين التذاكر

• يمنع فتح أي تيكيت وإغلاقه بدون سبب، وفي حال المخالفة سيتم إعطاؤك تايم اوت
• يمنع فتح أكثر من تيكيت لنفس السبب
• يرجى احترام الإدارة وشرح مشكلتك بشكل واضح داخل التذكرة.

━━━━━━━━━━━━━━━━━━━━━━━
> نتمنى لكم تجربة ممتعة
**`)
    .setImage(banner)
    .setFooter({ text: 'Elsisy Community • Ticket System' });

const panelMenu = new StringSelectMenuBuilder().setCustomId('ticket_menu').setPlaceholder('اختر القسم');
Object.entries(tickets).forEach(([key, value]) => panelMenu.addOptions({ label: value.name, value: key, emoji: value.emoji }));
const panelRow = new ActionRowBuilder().addComponents(panelMenu);



function isTicketChannel(channel) {
    if (!channel?.id) return false;
    return Boolean(ticketData[channel.id])
        || /^(?:ticket_|ticket-|Closed-Climed-)/i.test(channel.name || '')
        || Object.values(tickets).some(type => type.category && type.category === channel.parentId);
}

function getMessageSnapshot(message) {
    return {
        messageId: message.id,
        author: message.member?.displayName
            || message.author?.globalName
            || message.author?.username
            || 'عضو غير معروف',
        authorId: message.author?.id || null,
        content: String(message.content || '').slice(0, 4000),
        createdAt: message.createdTimestamp || Date.now(),
        attachments: [...(message.attachments?.values?.() || [])].map(file => ({
            name: file.name || 'Attachment',
            url: file.url || null,
            contentType: file.contentType || null
        })),
        embeds: (message.embeds || []).map(embed => {
            const value = typeof embed.toJSON === 'function' ? embed.toJSON() : (embed.data || embed);
            return { title: value.title || '', description: value.description || '' };
        })
    };
}

// Archive messages as they arrive. A deleted message cannot be fetched afterwards.
client.on('messageCreate', message => {
    try {
        if (!message.guild || message.author?.bot || !isTicketChannel(message.channel)) return;
        const data = ticketData[message.channel.id] || recoverTicketData(message.channel);
        if (!data) return;
        if (!Array.isArray(data.messageArchive)) data.messageArchive = [];
        data.messageArchive.push(getMessageSnapshot(message));
        if (data.messageArchive.length > 2000) {
            data.messageArchive.splice(0, data.messageArchive.length - 2000);
        }
        saveTicketData();
    } catch (error) {
        console.error('[TRANSCRIPT] Failed to archive ticket message:', error);
    }
});

async function recordDeletedMessage(message) {
    try {
        if (!message?.guild || !message.channel?.id || !isTicketChannel(message.channel)) return;
        const data = ticketData[message.channel.id] || recoverTicketData(message.channel);
        if (!data) return;

        if (!Array.isArray(data.deletedMessages)) data.deletedMessages = [];
        if (data.deletedMessages.some(item => item.messageId === message.id)) return;

        const archivedIndex = Array.isArray(data.messageArchive)
            ? data.messageArchive.findIndex(item => item.messageId === message.id)
            : -1;
        const archived = archivedIndex >= 0 ? data.messageArchive[archivedIndex] : null;

        // If this message was already in Discord.js cache, use it as a fallback.
        const cached = message.partial
            ? message.channel.messages?.cache?.get(message.id)
            : message;
        const snapshot = archived || (cached ? getMessageSnapshot(cached) : {
            messageId: message.id,
            author: message.author?.globalName || message.author?.username || 'عضو غير معروف',
            authorId: message.author?.id || null,
            content: '',
            attachments: [],
            embeds: []
        });

        data.deletedMessages.push({
            ...snapshot,
            deletedAt: Date.now(),
            contentAvailable: Boolean(snapshot.content)
        });

        if (archivedIndex >= 0) data.messageArchive.splice(archivedIndex, 1);
        if (data.deletedMessages.length > 1000) {
            data.deletedMessages.splice(0, data.deletedMessages.length - 1000);
        }

        saveTicketData();
        console.log(`[TRANSCRIPT] Recorded deleted message ${message.id} in ticket ${message.channel.id}; contentAvailable=${Boolean(snapshot.content)}`);
    } catch (error) {
        console.error('[TRANSCRIPT] Failed to record deleted message:', error);
    }
}

client.on('messageDelete', recordDeletedMessage);
client.on('messageDeleteBulk', async messages => {
    for (const message of messages.values()) await recordDeletedMessage(message);
});

client.once('clientReady', () => console.log(`${client.user.tag} جاهز`));

client.on('interactionCreate', async interaction => {
    console.log('[INTERACTION] Received:', {
        type: interaction.type,
        customId: interaction.customId || null,
        commandName: interaction.commandName || null,
        channelId: interaction.channelId || null,
        userId: interaction.user?.id || null
    });
    try {
        if (interaction.isChatInputCommand() && interaction.commandName === 'ticket') {
            if (!interaction.member.roles.cache.has(process.env.TICKET_PANEL_ROLE))
                return interaction.reply({ content: '❌ ليس لديك صلاحية', ephemeral: true });
            return interaction.reply({ embeds: [panelEmbed], components: [panelRow] });
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'ticket_menu') {
            await interaction.deferReply({ ephemeral: true });
            const data = tickets[interaction.values[0]];
            const number = getTicketNumber();
            const channel = await interaction.guild.channels.create({
                name: `ticket_${number}_${interaction.user.username}`.slice(0, 100),
                type: ChannelType.GuildText,
                parent: data.category,
                permissionOverwrites: [
                    { id: interaction.guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
                    { id: interaction.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] },
                    ...staffRoles().map(id => ({ id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] }))
                ]
            });

            let description = '';
            if (interaction.values[0] === 'other') description = `

** تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
📌 نوع التذكرة
تقديم علي Editor Team
🔎 شرح التذكرة
مرحبًا بك في قسم التقديم على Team Editors.

يرجى الإجابة على الأسئلة التالية:

• الاسم:
• العمر:
• البرامج التي تستخدمها:
• هل لديك خبرة سابقة؟
• لماذا ترغب في الانضمام إلى Team Editors؟

بعد إرسال إجاباتك، سيتم مراجعة طلبك والرد عليك في أقرب وقت ممكن.
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
             **   `;
            if (interaction.values[0] === 'report') description = `**
تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
📌 نوع التذكرة
شكوي
🔎 شرح التذكرة

📝 ماذا يحدث الآن؟
✅ تم إنشاء قناة خاصة لك
✅ سيقوم فريق الدعم بالرد عليك قريباً
✅ يرجى شرح المشكلة بالتفصيل
✅ احرص على الرد بسرعة
━━━━━━━━━━━━━━━━━━━━━━━
⚡ الخطوات التالية:
1️⃣ اشرح المشكلة أو الطلب بالتفصيل
2️⃣ انتظر رد فريق الدعم
3️⃣ عندما تنتهي اضغط "إغلاق التيكت"
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
              **  `;
            if (interaction.values[0] === 'support') description = `**
 تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
📌 نوع التذكرة
دعم فني
🔎 شرح التذكرة
للحصول علي اي مساعده
📝 ماذا يحدث الآن؟
✅ تم إنشاء قناة خاصة لك
✅ سيقوم فريق الدعم بالرد عليك قريباً
✅ يرجى شرح المشكلة بالتفصيل
✅ احرص على الرد بسرعة
━━━━━━━━━━━━━━━━━━━━━━━
⚡ الخطوات التالية:
1️⃣ اشرح المشكلة أو الطلب بالتفصيل
2️⃣ انتظر رد فريق الدعم
3️⃣ عندما تنتهي اضغط "إغلاق التيكت"
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
             **   `;
            if (interaction.values[0] === 'management') description = `

** تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
تقديم علي Mod Kick

🔎 شرح التذكرة
مرحبًا بك في قسم التقديم على فريق Mod Kick.

يرجى الإجابة على الأسئلة التالية:

• الاسم:
• العمر:
• عدد ساعات التواجد اليومية:
• لماذا ترغب في الانضمام إلى فريق Mod Kick؟
• هل لديك أي خبرة سابقة؟

بعد إرسال إجاباتك، يرجى انتظار رد الإدارة وعدم عمل منشن أو الاستفسار عن حالة طلبك حتى يتم مراجعته.
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
              **  `;

            ticketData[channel.id] = {
                number: String(number), type: interaction.values[0], typeName: data.name,
                ownerId: interaction.user.id, openedBy: interaction.user.id,
                claimedBy: null, status: 'مفتوحة', channelMention: `<#${channel.id}>`,
                createdAt: Date.now()
            };
            saveTicketData();

            const ticketEmbed = new EmbedBuilder().setColor('#8B0000').setTitle(`${data.emoji} ${data.name}`)
                .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true })).setDescription(description).setImage(banner)
                .setFooter({ text: 'Elsisy Community • Ticket System' });

            await channel.send({ content: `<@&${data.role}> | ${interaction.user}`, embeds: [ticketEmbed], components: [ticketButtons()] });
            await updateTicketLog(channel.id);
            await sendActionLog(channel.id, 'تم إنشاء التذكرة', interaction.user, [
                { name: '👤 صاحب التذكرة', value: `<@${ticketData[channel.id].ownerId}>`, inline: true }
            ]);
            return interaction.editReply({ content: `✅ تم إنشاء التذكرة ${channel}` });
        }

        if (interaction.isButton() && interaction.customId === 'claim_ticket') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ ليس لديك صلاحية استلام هذا التكت', ephemeral: true });
            const data = ticketData[interaction.channel.id];
            if (!data) return interaction.reply({ content: '❌ بيانات التذكرة غير موجودة.', ephemeral: true });
            if (data.claimedBy && data.claimedBy !== interaction.user.id) return interaction.reply({ content: `❌ التذكرة مستلمة بالفعل بواسطة <@${data.claimedBy}>`, ephemeral: true });
            data.claimedBy = interaction.user.id;
            data.status = 'قيد المتابعة';
            saveTicketData();
            await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم استلام التذكرة', interaction.user, [
                { name: '👤 المسؤول الحالي', value: `<@${interaction.user.id}>`, inline: true }
            ]);
            await interaction.reply({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('✅ تم استلام التذكرة').setDescription(`تم استلام التذكرة بواسطة ${interaction.user}\n\nسيتم الرد عليك قريباً.`)] });
            // Claiming does not rename the channel: Discord allows only about two renames
            // per channel every 10 minutes and that budget belongs to the rename action.
            // The claimed state lives in ticketData (claimedBy + status).
            return;
        }

        if (interaction.isButton() && interaction.customId === 'manage_ticket') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ زر الإدارة متاح فقط لأعضاء الـ Staff.', ephemeral: true });
            return interaction.reply({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('⚙️ إدارة التذكرة').setDescription('اختر الإجراء الذي تريد تنفيذه من القائمة التالية.')], components: [managementRow()], ephemeral: true });
        }

        if (interaction.isButton() && interaction.customId === 'close_ticket') {
            const data = ticketData[interaction.channel.id];
            const modal = new ModalBuilder().setCustomId('close_ticket_modal').setTitle('🔒 إغلاق التذكرة');
            const reason = new TextInputBuilder().setCustomId('close_reason').setLabel('سبب إغلاق التذكرة').setPlaceholder('اكتب سبب إغلاق التذكرة هنا...').setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(3).setMaxLength(500);
            modal.addComponents(new ActionRowBuilder().addComponents(reason));
            return interaction.showModal(modal);
        }

        if (interaction.isButton() && interaction.customId === 'delete_ticket') {
            const data = recoverTicketData(interaction.channel);
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ ليس لديك صلاحية حذف التذكرة.', ephemeral: true });
            if (!data) return interaction.reply({ content: '❌ تعذر استعادة بيانات التذكرة القديمة.', ephemeral: true });

            await interaction.deferReply();
            data.deletedBy = interaction.user.id;
            data.deletedAt = Date.now();
            saveTicketData();
            await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم حذف التذكرة', interaction.user, [
                { name: '🗑️ الحالة وقت الحذف', value: data.status || 'غير معروف', inline: true }
            ]);

            const ownerMember = data.ownerId ? await interaction.guild.members.fetch(data.ownerId).catch(() => null) : null;
            const claimedMember = data.claimedBy ? await interaction.guild.members.fetch(data.claimedBy).catch(() => null) : null;
            const transcript = await createCustomTranscript(interaction.channel, {
                ticketNumber: data.number,
                owner: ownerMember?.displayName || ownerMember?.user?.globalName || ownerMember?.user?.username || 'غير معروف',
                type: data.typeName,
                claimedBy: claimedMember?.displayName || claimedMember?.user?.globalName || claimedMember?.user?.username || 'لم يتم الاستلام',
                openedBy: data.openedBy,
                closedBy: data.closedBy,
                deletedBy: data.deletedBy,
                closeReason: data.closeReason,
                closedAt: data.closedAt,
                deletedMessages: data.deletedMessages || [],
                guild: interaction.guild
            });

            const logChannel = await getLogChannel();
            if (logChannel?.isTextBased()) await logChannel.send({ content: `📄 **Transcript التذكرة ${data.number}**`, files: [transcript] });

            const completionEmbed = new EmbedBuilder()
                .setColor('#16A34A')
                .setTitle('✅ تم حفظ الـ Transcript بنجاح')
                .setDescription('تم حفظ سجل التذكرة وإرساله إلى قناة السجلات.\n\n🗑️ سيتم حذف التذكرة خلال **5 ثواني**.')
                .setFooter({ text: `Elsisy Community • Ticket #${data.number || '0000'}` })
                .setTimestamp();
            await interaction.editReply({ embeds: [completionEmbed] });
            setTimeout(async () => { try { await interaction.channel.delete(); } catch {} }, 5000);
            return;
        }

        if (interaction.isModalSubmit() && interaction.customId === 'close_ticket_modal') {
            const data = recoverTicketData(interaction.channel);
            if (!data) return interaction.reply({ content: '❌ تعذر استعادة بيانات التذكرة القديمة.', ephemeral: true });
            if (!data.ownerId) return interaction.reply({ content: '❌ لم أتمكن من تحديد صاحب التذكرة القديمة من صلاحيات القناة؛ يمكن لفريق الإدارة مراجعتها يدويًا.', ephemeral: true });
            const reason = interaction.fields.getTextInputValue('close_reason');
            data.closedBy = interaction.user.id; data.closeReason = reason; data.status = 'مغلقة'; data.closedAt = Date.now();
            await interaction.channel.permissionOverwrites.edit(data.ownerId, { SendMessages: false });
            saveTicketData();
            await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم قفل التذكرة', interaction.user, [
                { name: '📝 السبب', value: reason.slice(0, 1024), inline: false }
            ]);
            const closeEmbed = new EmbedBuilder().setColor('#8B0000').setTitle('🔒 تم إغلاق التذكرة').setDescription(`تم إغلاق التذكرة بواسطة ${interaction.user}\n\n📝 **سبب الإغلاق:**\n> ${reason}`).setTimestamp();
            await interaction.reply({ embeds: [closeEmbed], components: [ticketButtons(true)] });
            // Closing does not rename the channel either; the closed state lives in
            // ticketData (status + closedBy + closedAt) and in the owner overwrite.
            return;
        }

        if (interaction.isModalSubmit() && interaction.customId === 'rename_modal') {
            const data = ticketData[interaction.channel.id];
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه الخاصية متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            if (!data) return interaction.reply({ content: '❌ بيانات التذكرة غير موجودة.', ephemeral: true });

            const newName = sanitizeTicketName(interaction.fields.getTextInputValue('ticket_name'));
            if (!newName) return interaction.reply({ content: '❌ اكتب اسمًا صالحًا للتذكرة (حروف عربي أو إنجليزي أو أرقام).', ephemeral: true });

            // Acknowledge first: a rename can wait on Discord's channel rate limit and the
            // interaction is only valid for 3 seconds.
            await interaction.deferReply({ ephemeral: true });

            const oldName = interaction.channel.name;
            const target = ticketChannelName(data, newName);
            const result = await safeRename(interaction.channel, target, `Ticket renamed by ${interaction.user.username}`);

            if (!result.ok) {
                const minutes = Math.max(1, Math.ceil((result.retryAfter || 0) / 60));
                const content = result.retryAfter > 0
                    ? `⏳ Discord مسموح له بتغييرين للاسم كل 10 دقايق، فالاسم هيتغير تلقائيًا بعد ${minutes} دقيقة من غير ما تعمل حاجة.`
                    : '❌ مقدرتش أغير اسم التذكرة، جرّب تاني بعد شوية.';
                return interaction.editReply({ content });
            }

            data.currentName = result.name;
            saveTicketData();
            sendActionLog(interaction.channel.id, 'تم تغيير اسم التذكرة', interaction.user, [
                { name: '📝 الاسم السابق', value: '`' + oldName + '`', inline: true },
                { name: '📝 الاسم الجديد', value: '`' + result.name + '`', inline: true }
            ]).catch(error => console.error('[RENAME] Action log failed:', error));
            return interaction.editReply({ content: `✅ تم تغيير اسم التذكرة إلى \`${result.name}\`` });
        }

        if (interaction.isModalSubmit() && interaction.customId === 'status_modal') {
            const data = ticketData[interaction.channel.id];
            const status = interaction.fields.getTextInputValue('ticket_status').trim();
            const allowed = ['مفتوحة', 'قيد المتابعة', 'معلقة', 'مغلقة'];
            if (!allowed.includes(status)) return interaction.reply({ content: `❌ الحالة يجب أن تكون واحدة من: ${allowed.join('، ')}`, ephemeral: true });
            if (status === 'مغلقة') return interaction.reply({ content: '❌ استخدم زر إغلاق التذكرة لإغلاقها وتسجيل السبب.', ephemeral: true });
            const oldStatus = data.status;
            data.status = status; saveTicketData(); await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم تغيير حالة التذكرة', interaction.user, [
                { name: '📊 الحالة السابقة', value: oldStatus || 'غير معروف', inline: true },
                { name: '📊 الحالة الجديدة', value: status, inline: true }
            ]);
            return interaction.reply({ content: `✅ تم تحديث حالة التذكرة إلى **${status}**.`, ephemeral: true });
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'ticket_management') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه القائمة متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            const action = interaction.values[0];
            if (action === 'add_member' || action === 'remove_member' || action === 'transfer') {
                const customId = action === 'add_member' ? 'add_member_select' : action === 'remove_member' ? 'remove_member_select' : 'transfer_member_select';
                const title = action === 'add_member' ? '➕ إضافة عضو' : action === 'remove_member' ? '➖ حذف عضو' : '👤 نقل المسؤول';
                const select = new UserSelectMenuBuilder().setCustomId(customId).setPlaceholder('اختر العضو').setMinValues(1).setMaxValues(1);
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle(title).setDescription('اختر العضو من القائمة التالية.')], components: [new ActionRowBuilder().addComponents(select)] });
            }
            if (action === 'rename') {
                const data = ticketData[interaction.channel.id];
                if (!data?.claimedBy) return interaction.reply({ content: '❌ لا يمكن تغيير اسم التذكرة إلا بعد استلامها.', ephemeral: true });
                const modal = new ModalBuilder().setCustomId('rename_modal').setTitle('✏️ تغيير اسم التذكرة');
                modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ticket_name').setLabel('الاسم الجديد').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)));
                console.log('[RENAME] Opening rename modal for:', interaction.channelId);
                return interaction.showModal(modal).catch(error => {
                    console.error('[RENAME] Failed to open modal:', error);
                    throw error;
                });
            }
            if (action === 'move') {
                const menu = new StringSelectMenuBuilder().setCustomId('move_ticket_select').setPlaceholder('اختر القسم الجديد');
                Object.entries(tickets).forEach(([key, value]) => menu.addOptions({ label: value.name, value: key, emoji: value.emoji }));
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('📂 نقل التذكرة').setDescription('اختر القسم الذي تريد نقل التذكرة إليه.')], components: [new ActionRowBuilder().addComponents(menu)] });
            }
            if (action === 'delete_ticket') {
                const data = ticketData[interaction.channel.id];
                if (!data) return interaction.reply({ content: '❌ بيانات التذكرة غير موجودة.', ephemeral: true });
                await interaction.deferReply({ ephemeral: true });
                data.deletedBy = interaction.user.id;
                data.deletedAt = Date.now();
                saveTicketData();
                await updateTicketLog(interaction.channel.id);
                await sendActionLog(interaction.channel.id, 'تم حذف التذكرة', interaction.user, [
                    { name: '🗑️ الحالة وقت الحذف', value: data.status || 'غير معروف', inline: true }
                ]);

                const ownerMember = await interaction.guild.members.fetch(data.ownerId).catch(() => null);
                const claimedMember = data.claimedBy ? await interaction.guild.members.fetch(data.claimedBy).catch(() => null) : null;
                const transcript = await createCustomTranscript(interaction.channel, {
                    ticketNumber: data.number,
                    owner: ownerMember?.displayName || ownerMember?.user?.globalName || ownerMember?.user?.username || 'غير معروف',
                    type: data.typeName,
                    claimedBy: claimedMember?.displayName || claimedMember?.user?.globalName || claimedMember?.user?.username || 'لم يتم الاستلام',
                    openedBy: data.openedBy,
                    closedBy: data.closedBy,
                    deletedBy: data.deletedBy,
                    closeReason: data.closeReason,
                    deletedMessages: data.deletedMessages || [],
                    guild: interaction.guild
                });
                const logChannel = await getLogChannel();
                if (logChannel?.isTextBased()) await logChannel.send({ content: `📄 **Transcript التذكرة ${data.number}**`, files: [transcript] });
                await interaction.editReply({ content: '✅ تم حفظ الـ Transcript وسيتم حذف التذكرة خلال 5 ثواني.' });
                setTimeout(async () => { try { await interaction.channel.delete(); } catch {} }, 5000);
                return;
            }
            if (action === 'notify') {
                const owner = getOwnerId(interaction.channel);
                if (!owner) return interaction.reply({ content: '❌ لم يتم العثور على صاحب التذكرة.', ephemeral: true });
                const ownerMember = await interaction.guild.members.fetch(owner).catch(() => null);
                const ownerName = ownerMember?.displayName || ownerMember?.user?.globalName || ownerMember?.user?.username || 'صاحب التذكرة';
                const notifyEmbed = new EmbedBuilder()
                    .setColor('#8B0000')
                    .setTitle('🔔 تنبيه صاحب التذكرة')
                    .setDescription(`**${ownerName}**، لديك تنبيه جديد من فريق الدعم داخل التذكرة.`)
                    .setTimestamp()
                    .setFooter({ text: 'Elsisy Community • Ticket System' });
                // Mention stays outside the embed so Discord actually notifies the user.
                await interaction.channel.send({ content: `<@${owner}>`, embeds: [notifyEmbed] });
                await sendActionLog(interaction.channel.id, 'تم إرسال تنبيه', interaction.user, [
                    { name: '🔔 المستلم', value: `<@${owner}>`, inline: true }
                ]);
                return interaction.reply({ content: '✅ تم إرسال التنبيه كـ Embed مع منشن لصاحب التذكرة.', ephemeral: true });
            }
            if (action === 'status') {
                const menu = new StringSelectMenuBuilder().setCustomId('status_select').setPlaceholder('اختر الحالة').addOptions(
                    { label: 'مفتوحة', value: 'مفتوحة', emoji: '🟢' },
                    { label: 'قيد المتابعة', value: 'قيد المتابعة', emoji: '🟡' },
                    { label: 'معلقة', value: 'معلقة', emoji: '🟠' }
                );
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('📊 حالة التذكرة').setDescription('اختر الحالة الجديدة للتذكرة.')], components: [new ActionRowBuilder().addComponents(menu)] });
            }
        }

        if (interaction.isUserSelectMenu()) {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه الخاصية متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            const targetId = interaction.values[0];
            const data = ticketData[interaction.channel.id];
            if (interaction.customId === 'add_member_select') {
                await interaction.channel.permissionOverwrites.edit(targetId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
                const addedMember = await interaction.guild.members.fetch(targetId).catch(() => null);
                const addedName = addedMember?.displayName || addedMember?.user?.globalName || addedMember?.user?.username || `<@${targetId}>`;
                const addedEmbed = new EmbedBuilder()
                    .setColor('#8B0000')
                    .setTitle('➕ تم إضافة عضو للتذكرة')
                    .setDescription(`تمت إضافة ${addedMember ? `<@${targetId}>` : addedName} إلى التذكرة بواسطة ${interaction.user}.`)
                    .addFields({ name: '👤 العضو المضاف', value: `<@${targetId}>`, inline: true })
                    .setTimestamp()
                    .setFooter({ text: 'Elsisy Community • Ticket System' });
                await interaction.channel.send({ embeds: [addedEmbed] });
                await sendActionLog(interaction.channel.id, 'تم إضافة عضو', interaction.user, [
                    { name: '👤 العضو', value: `<@${targetId}>`, inline: true }
                ]);
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('➕ تمت إضافة العضو').setDescription(`تم منح <@${targetId}> صلاحية الدخول للتذكرة.`)], components: [managementRow()] });
            }
            if (interaction.customId === 'remove_member_select') {
                if (targetId === data.ownerId) return interaction.reply({ content: '❌ لا يمكن إزالة صاحب التذكرة.', ephemeral: true });
                await interaction.channel.permissionOverwrites.delete(targetId).catch(() => {});
                await sendActionLog(interaction.channel.id, 'تم حذف عضو', interaction.user, [
                    { name: '👤 العضو', value: `<@${targetId}>`, inline: true }
                ]);
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('➖ تمت إزالة العضو').setDescription(`تم إزالة <@${targetId}> من التذكرة.`)], components: [managementRow()] });
            }
            if (interaction.customId === 'transfer_member_select') {
                const target = await interaction.guild.members.fetch(targetId).catch(() => null);
                if (!target || !isStaff(target)) return interaction.reply({ content: '❌ يجب اختيار مسؤول لديه أحد رولات الـ Staff المحددة.', ephemeral: true });
                const previousClaimedBy = data.claimedBy;
                data.claimedBy = targetId; data.status = 'قيد المتابعة'; saveTicketData();
                await updateTicketLog(interaction.channel.id);
                const previousResponsible = previousClaimedBy ? `<@${previousClaimedBy}>` : 'لم يكن هناك مسؤول';
                const transferEmbed = new EmbedBuilder()
                    .setColor('#8B0000')
                    .setTitle('👤 تم تغيير مسؤول التذكرة')
                    .setDescription(`تم تغيير مسؤول التذكرة بواسطة ${interaction.user}.`)
                    .addFields(
                        { name: '👤 المسؤول السابق', value: previousResponsible, inline: true },
                        { name: '👤 المسؤول الجديد', value: `<@${targetId}>`, inline: true }
                    )
                    .setTimestamp()
                    .setFooter({ text: 'Elsisy Community • Ticket System' });
                await interaction.channel.send({ embeds: [transferEmbed] });
    Client,
    GatewayIntentBits,
    SlashCommandBuilder,
    REST,
    Routes,
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    UserSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
    PermissionsBitField,
    ChannelType,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    Partials
} = require('discord.js');

const { createCustomTranscript } = require('./transcript');
require('dotenv').config();
const fs = require('fs');

const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    partials: [Partials.Message, Partials.Channel]
});

// JSON files stored in the bot's working directory.
const counterFile = './ticket-counter.json';
const dataFile = './ticket-data.json';
const banner = 'https://cdn.discordapp.com/attachments/1469082883498184899/1576291443205480508/file_000000000eb8821085b6a371a2407c35.png?ex=6b0c634e&is=6b0b11ce&hm=3ca77c27ac08b189e18c77b171ad73e4fa937d6d21491697dd093481dad1348f&';

const tickets = {
    other: { name: 'تقديم علي Editor Team', emoji: '✂️', category: process.env.CATEGORY_OTHER, role: process.env.ROLE_OTHER },
    report: { name: 'شكاوي', emoji: '⚠️', category: process.env.CATEGORY_REPORT, role: process.env.ROLE_REPORT },
    support: { name: 'دعم فني', emoji: '🖥️', category: process.env.CATEGORY_SUPPORT, role: process.env.ROLE_SUPPORT },
    management: { name: 'تقديم علي Mod Kick', emoji: '<:Kick:1529200674783629433>', category: process.env.CATEGORY_MANAGEMENT, role: process.env.ROLE_MANAGEMENT }
};

const staffRoles = () => [process.env.STAFF_ROLE_1, process.env.STAFF_ROLE_2].filter(Boolean);

function readJSON(file, fallback = {}) {
    try {
        if (!fs.existsSync(file)) return fallback;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { return fallback; }
}

function writeJSON(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

const ticketData = readJSON(dataFile, {});

function saveTicketData() { writeJSON(dataFile, ticketData); }

// Discord silently allows only ~2 channel renames per 10 minutes per channel. Every
// rename in the bot goes through one queue per channel so hitting that limit never
// breaks an action: the newest requested name wins, short waits are absorbed, and a
// long wait is retried in the background instead of throwing.
const renameQueue = new Map();

// Keep Arabic letters, English letters, digits, underscore and hyphen. A run of
// anything else collapses to a single hyphen, and the edges are trimmed.
function sanitizeTicketName(input) {
    return String(input || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-zA-Z0-9\u0600-\u06FF_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
}

// Open tickets keep the ticket_ prefix and closed tickets keep Closed-Climed-, so the
// ticket state is still readable from the channel name after any number of renames.
function ticketChannelName(data, label) {
    const number = String(data?.number || '0000');
    const clean = sanitizeTicketName(label) || 'ticket';
    const closed = data?.status === 'مغلقة' || /^Closed-/i.test(data?.currentName || '');
    return (closed ? `Closed-Climed-${number}-${clean}` : `ticket_${number}_${clean}`).slice(0, 100);
}

function isRateLimitError(error) {
    const retryAfter = Number(error?.rawError?.retry_after ?? error?.retryAfter ?? 0);
    const limited = error?.status === 429 || error?.httpStatus === 429 || error?.code === 20028 || retryAfter > 0;
    return { limited, retryAfter };
}

async function attemptRename(channel, target, reason) {
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            await channel.setName(target, reason);
            return { ok: true, name: target, retryAfter: 0 };
        } catch (error) {
            const { limited, retryAfter } = isRateLimitError(error);
            if (!limited) return { ok: false, name: target, error, retryAfter: 0 };
            // Short cooldowns are worth waiting out; long ones would freeze the action.
            if (retryAfter > 120) return { ok: false, name: target, limited: true, retryAfter };
            await new Promise(resolve => setTimeout(resolve, Math.ceil(retryAfter * 1000) + 500));
        }
    }
    return { ok: false, name: target, limited: true, retryAfter: 0 };
}

function scheduleRenameRetry(channel, target, reason, retryAfter) {
    setTimeout(async () => {
        try {
            await channel.setName(target, reason);
            console.log('[RENAME] Delayed rename applied:', target);
        } catch (error) {
            console.error('[RENAME] Delayed rename failed:', error.message);
        }
    }, Math.ceil(retryAfter * 1000) + 1000);
}

function safeRename(channel, nextName, reason = 'Ticket rename') {
    const target = String(nextName).slice(0, 100);
    const state = renameQueue.get(channel.id) || { chain: Promise.resolve() };
    state.next = target;
    state.reason = reason;
    state.chain = state.chain.then(async () => {
        const wanted = state.next;
        const why = state.reason;
        const result = await attemptRename(channel, wanted, why);
        if (!result.ok && result.retryAfter > 120) {
            scheduleRenameRetry(channel, wanted, why, result.retryAfter);
            return { ...result, scheduled: true };
        }
        return result;
    });
    renameQueue.set(channel.id, state);
    const current = state.chain;
    return current.finally(() => {
        if (renameQueue.get(channel.id) === state && state.chain === current) renameQueue.delete(channel.id);
    });
}

function getTicketNumber() {
    const data = readJSON(counterFile, { counter: 1 });
    const number = Number(data.counter) || 1;
    writeJSON(counterFile, { counter: number + 1 });
    return number;
}

// Recover basic metadata for tickets created before storage was configured.
function recoverTicketData(channel) {
    if (!channel?.id || !channel?.guild) return null;
    if (ticketData[channel.id]) return ticketData[channel.id];

    const nameMatch = channel.name.match(/(?:ticket_|Closed-Climed-|ticket-|^)(\d+)/i)
        || channel.name.match(/(\d+)/);
    const number = nameMatch?.[1] || '0000';
    const parentId = channel.parentId;
    const typeEntry = Object.entries(tickets).find(([, type]) => type.category && type.category === parentId);
    const ownerOverwrite = channel.permissionOverwrites.cache.find(overwrite =>
        overwrite.type === 1 &&
        overwrite.id !== client.user?.id &&
        overwrite.allow.has(PermissionsBitField.Flags.ViewChannel) &&
        overwrite.allow.has(PermissionsBitField.Flags.SendMessages)
    );
    const ownerId = ownerOverwrite?.id || null;
    // Claim and close no longer rename the channel, so the name prefix is only a hint
    // for tickets created before that change. Closing denies SendMessages for the
    // owner, so the overwrite still tells us the state without reading the name.
    const ownerBlocked = Boolean(ownerOverwrite?.deny?.has(PermissionsBitField.Flags.SendMessages));
    const closed = ownerBlocked || /^Closed-/i.test(channel.name);

    const data = {
        number: String(number),
        type: typeEntry?.[0] || 'unknown',
        typeName: typeEntry?.[1]?.name || 'تذكرة قديمة',
        ownerId,
        openedBy: ownerId,
        claimedBy: null,
        status: closed ? 'مغلقة' : 'مفتوحة',
        channelMention: `<#${channel.id}>`,
        createdAt: channel.createdTimestamp || Date.now(),
        recovered: true
    };
    ticketData[channel.id] = data;
    saveTicketData();
    return data;
}

async function syncTicketCounter() {
    let maxNumber = 0;
    // The store is authoritative: a ticket that was renamed, deleted or never had its
    // number in the channel name must not make the counter start over.
    for (const stored of Object.values(ticketData)) {
        const storedNumber = Number(stored?.number);
        if (Number.isFinite(storedNumber)) maxNumber = Math.max(maxNumber, storedNumber);
    }
    for (const guild of client.guilds.cache.values()) {
        const channels = await guild.channels.fetch().catch(() => null);
        if (!channels) continue;
        for (const channel of channels.values()) {
            if (!channel?.isTextBased?.()) continue;
            const match = channel.name.match(/^(?:ticket_|Closed-Climed-|ticket-)(\d+)/i)
                || channel.name.match(/^(\d+)[_-]/);
            if (match) maxNumber = Math.max(maxNumber, Number(match[1]) || 0);
        }
    }
    const current = Number(readJSON(counterFile, { counter: 1 }).counter) || 1;
    if (current <= maxNumber) writeJSON(counterFile, { counter: maxNumber + 1 });
}

function isStaff(member) {
    return staffRoles().some(role => member?.roles?.cache?.has(role));
}

function isClaimedBy(member, channelId) {
    return ticketData[channelId]?.claimedBy === member.id;
}

function canManageTicket(member, channelId) {
    // Management is available to every configured Staff member.
    return isStaff(member);
}

function ticketNumber(channel) {
    return ticketData[channel.id]?.number || channel.name.match(/\d+/)?.[0] || '0000';
}

function getOwnerId(channel) {
    return ticketData[channel.id]?.ownerId || channel.permissionOverwrites.cache.find(o =>
        o.type === 1 && o.allow.has(PermissionsBitField.Flags.ViewChannel)
    )?.id;
}

function getTypeName(channel) {
    return ticketData[channel.id]?.typeName || 'غير معروف';
}

function baseLogEmbed(data) {
    const status = data.status || 'مفتوحة';
    return new EmbedBuilder()
        .setColor(status === 'مغلقة' ? '#ff4d4d' : status === 'معلقة' ? '#ffaa00' : '#584702')
        .setTitle('🎫 Ticket Log')
        .setDescription(`**${data.typeName || 'Ticket'}** • ${data.channelMention || 'غير معروف'}`)
        .addFields(
            { name: '🎟️ رقم التذكرة', value: `\`${data.number || '0000'}\``, inline: true },
            { name: '📁 القسم', value: data.typeName || 'غير معروف', inline: true },
            { name: '👤 صاحب التذكرة', value: data.ownerId ? `<@${data.ownerId}>` : 'غير معروف', inline: true },
            { name: '📥 فتح التذكرة', value: data.openedBy ? `<@${data.openedBy}>` : 'غير معروف', inline: true },
            { name: '📌 المستلم الحالي', value: data.claimedBy ? `<@${data.claimedBy}>` : 'لم يتم الاستلام', inline: true },
            { name: '📊 الحالة', value: data.status || 'مفتوحة', inline: true },
            { name: '🔒 الإغلاق', value: data.closedBy ? `<@${data.closedBy}>\n**السبب:** ${data.closeReason || 'غير محدد'}` : 'لم تُغلق بعد', inline: false },
            { name: '🗑️ الحذف', value: data.deletedBy ? `<@${data.deletedBy}>` : 'لم تُحذف بعد', inline: false }
        )
        .setTimestamp(new Date())
        .setFooter({ text: 'Elsisy Community • Ticket System' });
}

async function getLogChannel() {
    const guildId = process.env.LOG_GUILD_ID;
    const channelId = process.env.LOG_CHANNEL_ID;
    if (!guildId || !channelId) return null;
    try {
        const guild = await client.guilds.fetch(guildId);
        return await guild.channels.fetch(channelId);
    } catch (e) {
        console.error('Log channel error:', e.message);
        return null;
    }
}

async function updateTicketLog(channelId) {
    const data = ticketData[channelId];
    if (!data) return null;
    const logChannel = await getLogChannel();
    if (!logChannel?.isTextBased()) return null;

    const embed = baseLogEmbed(data);
    let message = null;
    if (data.logMessageId) {
        try { message = await logChannel.messages.fetch(data.logMessageId); } catch {}
    }

    if (message) await message.edit({ embeds: [embed] });
    else {
        message = await logChannel.send({ embeds: [embed] });
        data.logMessageId = message.id;
        saveTicketData();
    }
    return message;
}

async function getActionLogChannel() {
    const guildId = process.env.LOG_GUILD_ID;
    const channelId = process.env.ACTION_LOG_CHANNEL_ID;
    if (!guildId || !channelId) return null;
    try {
        const guild = await client.guilds.fetch(guildId);
        return await guild.channels.fetch(channelId);
    } catch (e) {
        console.error('Action log channel error:', e.message);
        return null;
    }
}

async function sendActionLog(channelId, action, actor, extraFields = []) {
    const data = ticketData[channelId];
    if (!data) return null;
    const logChannel = await getActionLogChannel();
    if (!logChannel?.isTextBased()) return null;

    const fields = [
        { name: '🎟️ رقم التذكرة', value: `\`${data.number || '0000'}\``, inline: true },
        { name: '👮 بواسطة', value: actor?.id ? `<@${actor.id}>` : 'غير معروف', inline: true },
        { name: '📁 القسم', value: data.typeName || 'غير معروف', inline: true },
        ...extraFields
    ];

    const embed = new EmbedBuilder()
        .setColor('#8B0000')
        .setTitle(`📋 ${action}`)
        .addFields(fields)
        .setTimestamp()
        .setFooter({ text: 'Elsisy Community • Ticket Actions' });

    return logChannel.send({ embeds: [embed] });
}

function managementRow(disabled = false) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId('ticket_management')
        .setPlaceholder('⚙️ اختر إجراء الإدارة')
        .setDisabled(disabled)
        .addOptions(
            { label: 'إضافة عضو', description: 'منح عضو صلاحية الدخول للتذكرة', value: 'add_member', emoji: '➕' },
            { label: 'حذف عضو', description: 'إزالة عضو من التذكرة', value: 'remove_member', emoji: '➖' },
            { label: 'تغيير اسم التذكرة', description: 'تعديل اسم قناة التذكرة', value: 'rename', emoji: '✏️' },
            { label: 'نقل التذكرة', description: 'نقل التذكرة إلى قسم آخر', value: 'move', emoji: '📂' },
            { label: 'إرسال تنبيه', description: 'تنبيه صاحب التذكرة داخل القناة', value: 'notify', emoji: '🔔' },
            { label: 'تغيير حالة التذكرة', description: 'تحديث حالة التذكرة', value: 'status', emoji: '📊' },
            { label: 'نقل المسؤول', description: 'تسليم التذكرة لمسؤول آخر', value: 'transfer', emoji: '👤' },
            { label: 'حذف التذكرة', description: 'حذف التذكرة', value: 'delete_ticket', emoji: '🗑️' }
        );
    return new ActionRowBuilder().addComponents(menu);
}

function ticketButtons(closed = false) {
    if (closed) {
        return new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('delete_ticket').setLabel('حذف التذكرة').setEmoji('🗑️').setStyle(ButtonStyle.Danger)
        );
    }
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('claim_ticket').setLabel('استلام').setEmoji('📌').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('close_ticket').setLabel('اغلاق').setEmoji('🔒').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('manage_ticket').setLabel('إدارة').setEmoji('⚙️').setStyle(ButtonStyle.Secondary)
    );
}

const panelEmbed = new EmbedBuilder()
    .setColor('#8B0000')
    .setTitle('📩 Elsisy Support Center')
    .setDescription(`**
## 🎟️ نظام التذاكر
### Elsisy مرحبًا بك في مركز الدعم الخاص بـ

يمكنك فتح التذاكر من هنا عن طريق الضغط على الزر المناسب حسب اختيارك.

### 🎫 تذكرة كيك
للتقديم على فريق المودات.

### 🛠️ دعم فني
لتقديم شكوى أو طلب مساعدة.

### ⚠️ شكاوي
لتقديم شكوى على أحد أعضاء السيرفر أو أحد أفراد الطاقم
━━━━━━━━━━━━━━━━━━━━━━━

### 📜 قوانين التذاكر

• يمنع فتح أي تيكيت وإغلاقه بدون سبب، وفي حال المخالفة سيتم إعطاؤك تايم اوت
• يمنع فتح أكثر من تيكيت لنفس السبب
• يرجى احترام الإدارة وشرح مشكلتك بشكل واضح داخل التذكرة.

━━━━━━━━━━━━━━━━━━━━━━━
> نتمنى لكم تجربة ممتعة
**`)
    .setImage(banner)
    .setFooter({ text: 'Elsisy Community • Ticket System' });

const panelMenu = new StringSelectMenuBuilder().setCustomId('ticket_menu').setPlaceholder('اختر القسم');
Object.entries(tickets).forEach(([key, value]) => panelMenu.addOptions({ label: value.name, value: key, emoji: value.emoji }));
const panelRow = new ActionRowBuilder().addComponents(panelMenu);



function isTicketChannel(channel) {
    if (!channel?.id) return false;
    return Boolean(ticketData[channel.id])
        || /^(?:ticket_|ticket-|Closed-Climed-)/i.test(channel.name || '')
        || Object.values(tickets).some(type => type.category && type.category === channel.parentId);
}

function getMessageSnapshot(message) {
    return {
        messageId: message.id,
        author: message.member?.displayName
            || message.author?.globalName
            || message.author?.username
            || 'عضو غير معروف',
        authorId: message.author?.id || null,
        content: String(message.content || '').slice(0, 4000),
        createdAt: message.createdTimestamp || Date.now(),
        attachments: [...(message.attachments?.values?.() || [])].map(file => ({
            name: file.name || 'Attachment',
            url: file.url || null,
            contentType: file.contentType || null
        })),
        embeds: (message.embeds || []).map(embed => {
            const value = typeof embed.toJSON === 'function' ? embed.toJSON() : (embed.data || embed);
            return { title: value.title || '', description: value.description || '' };
        })
    };
}

// Archive messages as they arrive. A deleted message cannot be fetched afterwards.
client.on('messageCreate', message => {
    try {
        if (!message.guild || message.author?.bot || !isTicketChannel(message.channel)) return;
        const data = ticketData[message.channel.id] || recoverTicketData(message.channel);
        if (!data) return;
        if (!Array.isArray(data.messageArchive)) data.messageArchive = [];
        data.messageArchive.push(getMessageSnapshot(message));
        if (data.messageArchive.length > 2000) {
            data.messageArchive.splice(0, data.messageArchive.length - 2000);
        }
        saveTicketData();
    } catch (error) {
        console.error('[TRANSCRIPT] Failed to archive ticket message:', error);
    }
});

async function recordDeletedMessage(message) {
    try {
        if (!message?.guild || !message.channel?.id || !isTicketChannel(message.channel)) return;
        const data = ticketData[message.channel.id] || recoverTicketData(message.channel);
        if (!data) return;

        if (!Array.isArray(data.deletedMessages)) data.deletedMessages = [];
        if (data.deletedMessages.some(item => item.messageId === message.id)) return;

        const archivedIndex = Array.isArray(data.messageArchive)
            ? data.messageArchive.findIndex(item => item.messageId === message.id)
            : -1;
        const archived = archivedIndex >= 0 ? data.messageArchive[archivedIndex] : null;

        // If this message was already in Discord.js cache, use it as a fallback.
        const cached = message.partial
            ? message.channel.messages?.cache?.get(message.id)
            : message;
        const snapshot = archived || (cached ? getMessageSnapshot(cached) : {
            messageId: message.id,
            author: message.author?.globalName || message.author?.username || 'عضو غير معروف',
            authorId: message.author?.id || null,
            content: '',
            attachments: [],
            embeds: []
        });

        data.deletedMessages.push({
            ...snapshot,
            deletedAt: Date.now(),
            contentAvailable: Boolean(snapshot.content)
        });

        if (archivedIndex >= 0) data.messageArchive.splice(archivedIndex, 1);
        if (data.deletedMessages.length > 1000) {
            data.deletedMessages.splice(0, data.deletedMessages.length - 1000);
        }

        saveTicketData();
        console.log(`[TRANSCRIPT] Recorded deleted message ${message.id} in ticket ${message.channel.id}; contentAvailable=${Boolean(snapshot.content)}`);
    } catch (error) {
        console.error('[TRANSCRIPT] Failed to record deleted message:', error);
    }
}

client.on('messageDelete', recordDeletedMessage);
client.on('messageDeleteBulk', async messages => {
    for (const message of messages.values()) await recordDeletedMessage(message);
});

client.once('clientReady', () => console.log(`${client.user.tag} جاهز`));

client.on('interactionCreate', async interaction => {
    console.log('[INTERACTION] Received:', {
        type: interaction.type,
        customId: interaction.customId || null,
        commandName: interaction.commandName || null,
        channelId: interaction.channelId || null,
        userId: interaction.user?.id || null
    });
    try {
        if (interaction.isChatInputCommand() && interaction.commandName === 'ticket') {
            if (!interaction.member.roles.cache.has(process.env.TICKET_PANEL_ROLE))
                return interaction.reply({ content: '❌ ليس لديك صلاحية', ephemeral: true });
            return interaction.reply({ embeds: [panelEmbed], components: [panelRow] });
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'ticket_menu') {
            await interaction.deferReply({ ephemeral: true });
            const data = tickets[interaction.values[0]];
            const number = getTicketNumber();
            const channel = await interaction.guild.channels.create({
                name: `ticket_${number}_${interaction.user.username}`.slice(0, 100),
                type: ChannelType.GuildText,
                parent: data.category,
                permissionOverwrites: [
                    { id: interaction.guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
                    { id: interaction.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] },
                    ...staffRoles().map(id => ({ id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] }))
                ]
            });

            let description = '';
            if (interaction.values[0] === 'other') description = `

** تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
📌 نوع التذكرة
تقديم علي Editor Team
🔎 شرح التذكرة
مرحبًا بك في قسم التقديم على Team Editors.

يرجى الإجابة على الأسئلة التالية:

• الاسم:
• العمر:
• البرامج التي تستخدمها:
• هل لديك خبرة سابقة؟
• لماذا ترغب في الانضمام إلى Team Editors؟

بعد إرسال إجاباتك، سيتم مراجعة طلبك والرد عليك في أقرب وقت ممكن.
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
             **   `;
            if (interaction.values[0] === 'report') description = `**
تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
📌 نوع التذكرة
شكوي
🔎 شرح التذكرة

📝 ماذا يحدث الآن؟
✅ تم إنشاء قناة خاصة لك
✅ سيقوم فريق الدعم بالرد عليك قريباً
✅ يرجى شرح المشكلة بالتفصيل
✅ احرص على الرد بسرعة
━━━━━━━━━━━━━━━━━━━━━━━
⚡ الخطوات التالية:
1️⃣ اشرح المشكلة أو الطلب بالتفصيل
2️⃣ انتظر رد فريق الدعم
3️⃣ عندما تنتهي اضغط "إغلاق التيكت"
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
              **  `;
            if (interaction.values[0] === 'support') description = `**
 تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
📌 نوع التذكرة
دعم فني
🔎 شرح التذكرة
للحصول علي اي مساعده
📝 ماذا يحدث الآن؟
✅ تم إنشاء قناة خاصة لك
✅ سيقوم فريق الدعم بالرد عليك قريباً
✅ يرجى شرح المشكلة بالتفصيل
✅ احرص على الرد بسرعة
━━━━━━━━━━━━━━━━━━━━━━━
⚡ الخطوات التالية:
1️⃣ اشرح المشكلة أو الطلب بالتفصيل
2️⃣ انتظر رد فريق الدعم
3️⃣ عندما تنتهي اضغط "إغلاق التيكت"
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
             **   `;
            if (interaction.values[0] === 'management') description = `

** تم إنشاء تذكرة:🎟️
شكراً لتواصلك معنا 👤 ${interaction.user}
━━━━━━━━━━━━━━━━━━━━━━━
تقديم علي Mod Kick

🔎 شرح التذكرة
مرحبًا بك في قسم التقديم على فريق Mod Kick.

يرجى الإجابة على الأسئلة التالية:

• الاسم:
• العمر:
• عدد ساعات التواجد اليومية:
• لماذا ترغب في الانضمام إلى فريق Mod Kick؟
• هل لديك أي خبرة سابقة؟

بعد إرسال إجاباتك، يرجى انتظار رد الإدارة وعدم عمل منشن أو الاستفسار عن حالة طلبك حتى يتم مراجعته.
━━━━━━━━━━━━━━━━━━━━━━━
💡 نصائح مهمة:
• كن واضحاً ومفصلاً في شرحك
• لا تشارك معلومات شخصية حساسة
• انتظر الرد بصبر
• شكراً لصبرك! 🙏
━━━━━━━━━━━━━━━━━━━━━━━
              **  `;

            ticketData[channel.id] = {
                number: String(number), type: interaction.values[0], typeName: data.name,
                ownerId: interaction.user.id, openedBy: interaction.user.id,
                claimedBy: null, status: 'مفتوحة', channelMention: `<#${channel.id}>`,
                createdAt: Date.now()
            };
            saveTicketData();

            const ticketEmbed = new EmbedBuilder().setColor('#8B0000').setTitle(`${data.emoji} ${data.name}`)
                .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true })).setDescription(description).setImage(banner)
                .setFooter({ text: 'Elsisy Community • Ticket System' });

            await channel.send({ content: `<@&${data.role}> | ${interaction.user}`, embeds: [ticketEmbed], components: [ticketButtons()] });
            await updateTicketLog(channel.id);
            await sendActionLog(channel.id, 'تم إنشاء التذكرة', interaction.user, [
                { name: '👤 صاحب التذكرة', value: `<@${ticketData[channel.id].ownerId}>`, inline: true }
            ]);
            return interaction.editReply({ content: `✅ تم إنشاء التذكرة ${channel}` });
        }

        if (interaction.isButton() && interaction.customId === 'claim_ticket') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ ليس لديك صلاحية استلام هذا التكت', ephemeral: true });
            const data = ticketData[interaction.channel.id];
            if (!data) return interaction.reply({ content: '❌ بيانات التذكرة غير موجودة.', ephemeral: true });
            if (data.claimedBy && data.claimedBy !== interaction.user.id) return interaction.reply({ content: `❌ التذكرة مستلمة بالفعل بواسطة <@${data.claimedBy}>`, ephemeral: true });
            data.claimedBy = interaction.user.id;
            data.status = 'قيد المتابعة';
            saveTicketData();
            await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم استلام التذكرة', interaction.user, [
                { name: '👤 المسؤول الحالي', value: `<@${interaction.user.id}>`, inline: true }
            ]);
            await interaction.reply({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('✅ تم استلام التذكرة').setDescription(`تم استلام التذكرة بواسطة ${interaction.user}\n\nسيتم الرد عليك قريباً.`)] });
            // Claiming does not rename the channel: Discord allows only about two renames
            // per channel every 10 minutes and that budget belongs to the rename action.
            // The claimed state lives in ticketData (claimedBy + status).
            return;
        }

        if (interaction.isButton() && interaction.customId === 'manage_ticket') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ زر الإدارة متاح فقط لأعضاء الـ Staff.', ephemeral: true });
            return interaction.reply({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('⚙️ إدارة التذكرة').setDescription('اختر الإجراء الذي تريد تنفيذه من القائمة التالية.')], components: [managementRow()], ephemeral: true });
        }

        if (interaction.isButton() && interaction.customId === 'close_ticket') {
            const data = ticketData[interaction.channel.id];
            const modal = new ModalBuilder().setCustomId('close_ticket_modal').setTitle('🔒 إغلاق التذكرة');
            const reason = new TextInputBuilder().setCustomId('close_reason').setLabel('سبب إغلاق التذكرة').setPlaceholder('اكتب سبب إغلاق التذكرة هنا...').setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(3).setMaxLength(500);
            modal.addComponents(new ActionRowBuilder().addComponents(reason));
            return interaction.showModal(modal);
        }

        if (interaction.isButton() && interaction.customId === 'delete_ticket') {
            const data = recoverTicketData(interaction.channel);
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ ليس لديك صلاحية حذف التذكرة.', ephemeral: true });
            if (!data) return interaction.reply({ content: '❌ تعذر استعادة بيانات التذكرة القديمة.', ephemeral: true });

            await interaction.deferReply();
            data.deletedBy = interaction.user.id;
            data.deletedAt = Date.now();
            saveTicketData();
            await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم حذف التذكرة', interaction.user, [
                { name: '🗑️ الحالة وقت الحذف', value: data.status || 'غير معروف', inline: true }
            ]);

            const ownerMember = data.ownerId ? await interaction.guild.members.fetch(data.ownerId).catch(() => null) : null;
            const claimedMember = data.claimedBy ? await interaction.guild.members.fetch(data.claimedBy).catch(() => null) : null;
            const transcript = await createCustomTranscript(interaction.channel, {
                ticketNumber: data.number,
                owner: ownerMember?.displayName || ownerMember?.user?.globalName || ownerMember?.user?.username || 'غير معروف',
                type: data.typeName,
                claimedBy: claimedMember?.displayName || claimedMember?.user?.globalName || claimedMember?.user?.username || 'لم يتم الاستلام',
                openedBy: data.openedBy,
                closedBy: data.closedBy,
                deletedBy: data.deletedBy,
                closeReason: data.closeReason,
                closedAt: data.closedAt,
                deletedMessages: data.deletedMessages || [],
                guild: interaction.guild
            });

            const logChannel = await getLogChannel();
            if (logChannel?.isTextBased()) await logChannel.send({ content: `📄 **Transcript التذكرة ${data.number}**`, files: [transcript] });

            const completionEmbed = new EmbedBuilder()
                .setColor('#16A34A')
                .setTitle('✅ تم حفظ الـ Transcript بنجاح')
                .setDescription('تم حفظ سجل التذكرة وإرساله إلى قناة السجلات.\n\n🗑️ سيتم حذف التذكرة خلال **5 ثواني**.')
                .setFooter({ text: `Elsisy Community • Ticket #${data.number || '0000'}` })
                .setTimestamp();
            await interaction.editReply({ embeds: [completionEmbed] });
            setTimeout(async () => { try { await interaction.channel.delete(); } catch {} }, 5000);
            return;
        }

        if (interaction.isModalSubmit() && interaction.customId === 'close_ticket_modal') {
            const data = recoverTicketData(interaction.channel);
            if (!data) return interaction.reply({ content: '❌ تعذر استعادة بيانات التذكرة القديمة.', ephemeral: true });
            if (!data.ownerId) return interaction.reply({ content: '❌ لم أتمكن من تحديد صاحب التذكرة القديمة من صلاحيات القناة؛ يمكن لفريق الإدارة مراجعتها يدويًا.', ephemeral: true });
            const reason = interaction.fields.getTextInputValue('close_reason');
            data.closedBy = interaction.user.id; data.closeReason = reason; data.status = 'مغلقة'; data.closedAt = Date.now();
            await interaction.channel.permissionOverwrites.edit(data.ownerId, { SendMessages: false });
            saveTicketData();
            await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم قفل التذكرة', interaction.user, [
                { name: '📝 السبب', value: reason.slice(0, 1024), inline: false }
            ]);
            const closeEmbed = new EmbedBuilder().setColor('#8B0000').setTitle('🔒 تم إغلاق التذكرة').setDescription(`تم إغلاق التذكرة بواسطة ${interaction.user}\n\n📝 **سبب الإغلاق:**\n> ${reason}`).setTimestamp();
            await interaction.reply({ embeds: [closeEmbed], components: [ticketButtons(true)] });
            // Closing does not rename the channel either; the closed state lives in
            // ticketData (status + closedBy + closedAt) and in the owner overwrite.
            return;
        }

        if (interaction.isModalSubmit() && interaction.customId === 'rename_modal') {
            const data = ticketData[interaction.channel.id];
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه الخاصية متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            if (!data) return interaction.reply({ content: '❌ بيانات التذكرة غير موجودة.', ephemeral: true });

            const newName = sanitizeTicketName(interaction.fields.getTextInputValue('ticket_name'));
            if (!newName) return interaction.reply({ content: '❌ اكتب اسمًا صالحًا للتذكرة (حروف عربي أو إنجليزي أو أرقام).', ephemeral: true });

            // Acknowledge first: a rename can wait on Discord's channel rate limit and the
            // interaction is only valid for 3 seconds.
            await interaction.deferReply({ ephemeral: true });

            const oldName = interaction.channel.name;
            const target = ticketChannelName(data, newName);
            const result = await safeRename(interaction.channel, target, `Ticket renamed by ${interaction.user.username}`);

            if (!result.ok) {
                const minutes = Math.max(1, Math.ceil((result.retryAfter || 0) / 60));
                const content = result.retryAfter > 0
                    ? `⏳ Discord مسموح له بتغييرين للاسم كل 10 دقايق، فالاسم هيتغير تلقائيًا بعد ${minutes} دقيقة من غير ما تعمل حاجة.`
                    : '❌ مقدرتش أغير اسم التذكرة، جرّب تاني بعد شوية.';
                return interaction.editReply({ content });
            }

            data.currentName = result.name;
            saveTicketData();
            sendActionLog(interaction.channel.id, 'تم تغيير اسم التذكرة', interaction.user, [
                { name: '📝 الاسم السابق', value: '`' + oldName + '`', inline: true },
                { name: '📝 الاسم الجديد', value: '`' + result.name + '`', inline: true }
            ]).catch(error => console.error('[RENAME] Action log failed:', error));
            return interaction.editReply({ content: `✅ تم تغيير اسم التذكرة إلى \`${result.name}\`` });
        }

        if (interaction.isModalSubmit() && interaction.customId === 'status_modal') {
            const data = ticketData[interaction.channel.id];
            const status = interaction.fields.getTextInputValue('ticket_status').trim();
            const allowed = ['مفتوحة', 'قيد المتابعة', 'معلقة', 'مغلقة'];
            if (!allowed.includes(status)) return interaction.reply({ content: `❌ الحالة يجب أن تكون واحدة من: ${allowed.join('، ')}`, ephemeral: true });
            if (status === 'مغلقة') return interaction.reply({ content: '❌ استخدم زر إغلاق التذكرة لإغلاقها وتسجيل السبب.', ephemeral: true });
            const oldStatus = data.status;
            data.status = status; saveTicketData(); await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم تغيير حالة التذكرة', interaction.user, [
                { name: '📊 الحالة السابقة', value: oldStatus || 'غير معروف', inline: true },
                { name: '📊 الحالة الجديدة', value: status, inline: true }
            ]);
            return interaction.reply({ content: `✅ تم تحديث حالة التذكرة إلى **${status}**.`, ephemeral: true });
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'ticket_management') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه القائمة متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            const action = interaction.values[0];
            if (action === 'add_member' || action === 'remove_member' || action === 'transfer') {
                const customId = action === 'add_member' ? 'add_member_select' : action === 'remove_member' ? 'remove_member_select' : 'transfer_member_select';
                const title = action === 'add_member' ? '➕ إضافة عضو' : action === 'remove_member' ? '➖ حذف عضو' : '👤 نقل المسؤول';
                const select = new UserSelectMenuBuilder().setCustomId(customId).setPlaceholder('اختر العضو').setMinValues(1).setMaxValues(1);
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle(title).setDescription('اختر العضو من القائمة التالية.')], components: [new ActionRowBuilder().addComponents(select)] });
            }
            if (action === 'rename') {
                const data = ticketData[interaction.channel.id];
                if (!data?.claimedBy) return interaction.reply({ content: '❌ لا يمكن تغيير اسم التذكرة إلا بعد استلامها.', ephemeral: true });
                const modal = new ModalBuilder().setCustomId('rename_modal').setTitle('✏️ تغيير اسم التذكرة');
                modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ticket_name').setLabel('الاسم الجديد').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)));
                console.log('[RENAME] Opening rename modal for:', interaction.channelId);
                return interaction.showModal(modal).catch(error => {
                    console.error('[RENAME] Failed to open modal:', error);
                    throw error;
                });
            }
            if (action === 'move') {
                const menu = new StringSelectMenuBuilder().setCustomId('move_ticket_select').setPlaceholder('اختر القسم الجديد');
                Object.entries(tickets).forEach(([key, value]) => menu.addOptions({ label: value.name, value: key, emoji: value.emoji }));
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('📂 نقل التذكرة').setDescription('اختر القسم الذي تريد نقل التذكرة إليه.')], components: [new ActionRowBuilder().addComponents(menu)] });
            }
            if (action === 'delete_ticket') {
                const data = ticketData[interaction.channel.id];
                if (!data) return interaction.reply({ content: '❌ بيانات التذكرة غير موجودة.', ephemeral: true });
                await interaction.deferReply({ ephemeral: true });
                data.deletedBy = interaction.user.id;
                data.deletedAt = Date.now();
                saveTicketData();
                await updateTicketLog(interaction.channel.id);
                await sendActionLog(interaction.channel.id, 'تم حذف التذكرة', interaction.user, [
                    { name: '🗑️ الحالة وقت الحذف', value: data.status || 'غير معروف', inline: true }
                ]);

                const ownerMember = await interaction.guild.members.fetch(data.ownerId).catch(() => null);
                const claimedMember = data.claimedBy ? await interaction.guild.members.fetch(data.claimedBy).catch(() => null) : null;
                const transcript = await createCustomTranscript(interaction.channel, {
                    ticketNumber: data.number,
                    owner: ownerMember?.displayName || ownerMember?.user?.globalName || ownerMember?.user?.username || 'غير معروف',
                    type: data.typeName,
                    claimedBy: claimedMember?.displayName || claimedMember?.user?.globalName || claimedMember?.user?.username || 'لم يتم الاستلام',
                    openedBy: data.openedBy,
                    closedBy: data.closedBy,
                    deletedBy: data.deletedBy,
                    closeReason: data.closeReason,
                    deletedMessages: data.deletedMessages || [],
                    guild: interaction.guild
                });
                const logChannel = await getLogChannel();
                if (logChannel?.isTextBased()) await logChannel.send({ content: `📄 **Transcript التذكرة ${data.number}**`, files: [transcript] });
                await interaction.editReply({ content: '✅ تم حفظ الـ Transcript وسيتم حذف التذكرة خلال 5 ثواني.' });
                setTimeout(async () => { try { await interaction.channel.delete(); } catch {} }, 5000);
                return;
            }
            if (action === 'notify') {
                const owner = getOwnerId(interaction.channel);
                if (!owner) return interaction.reply({ content: '❌ لم يتم العثور على صاحب التذكرة.', ephemeral: true });
                const ownerMember = await interaction.guild.members.fetch(owner).catch(() => null);
                const ownerName = ownerMember?.displayName || ownerMember?.user?.globalName || ownerMember?.user?.username || 'صاحب التذكرة';
                const notifyEmbed = new EmbedBuilder()
                    .setColor('#8B0000')
                    .setTitle('🔔 تنبيه صاحب التذكرة')
                    .setDescription(`**${ownerName}**، لديك تنبيه جديد من فريق الدعم داخل التذكرة.`)
                    .setTimestamp()
                    .setFooter({ text: 'Elsisy Community • Ticket System' });
                // Mention stays outside the embed so Discord actually notifies the user.
                await interaction.channel.send({ content: `<@${owner}>`, embeds: [notifyEmbed] });
                await sendActionLog(interaction.channel.id, 'تم إرسال تنبيه', interaction.user, [
                    { name: '🔔 المستلم', value: `<@${owner}>`, inline: true }
                ]);
                return interaction.reply({ content: '✅ تم إرسال التنبيه كـ Embed مع منشن لصاحب التذكرة.', ephemeral: true });
            }
            if (action === 'status') {
                const menu = new StringSelectMenuBuilder().setCustomId('status_select').setPlaceholder('اختر الحالة').addOptions(
                    { label: 'مفتوحة', value: 'مفتوحة', emoji: '🟢' },
                    { label: 'قيد المتابعة', value: 'قيد المتابعة', emoji: '🟡' },
                    { label: 'معلقة', value: 'معلقة', emoji: '🟠' }
                );
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('📊 حالة التذكرة').setDescription('اختر الحالة الجديدة للتذكرة.')], components: [new ActionRowBuilder().addComponents(menu)] });
            }
        }

        if (interaction.isUserSelectMenu()) {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه الخاصية متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            const targetId = interaction.values[0];
            const data = ticketData[interaction.channel.id];
            if (interaction.customId === 'add_member_select') {
                await interaction.channel.permissionOverwrites.edit(targetId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
                const addedMember = await interaction.guild.members.fetch(targetId).catch(() => null);
                const addedName = addedMember?.displayName || addedMember?.user?.globalName || addedMember?.user?.username || `<@${targetId}>`;
                const addedEmbed = new EmbedBuilder()
                    .setColor('#8B0000')
                    .setTitle('➕ تم إضافة عضو للتذكرة')
                    .setDescription(`تمت إضافة ${addedMember ? `<@${targetId}>` : addedName} إلى التذكرة بواسطة ${interaction.user}.`)
                    .addFields({ name: '👤 العضو المضاف', value: `<@${targetId}>`, inline: true })
                    .setTimestamp()
                    .setFooter({ text: 'Elsisy Community • Ticket System' });
                await interaction.channel.send({ embeds: [addedEmbed] });
                await sendActionLog(interaction.channel.id, 'تم إضافة عضو', interaction.user, [
                    { name: '👤 العضو', value: `<@${targetId}>`, inline: true }
                ]);
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('➕ تمت إضافة العضو').setDescription(`تم منح <@${targetId}> صلاحية الدخول للتذكرة.`)], components: [managementRow()] });
            }
            if (interaction.customId === 'remove_member_select') {
                if (targetId === data.ownerId) return interaction.reply({ content: '❌ لا يمكن إزالة صاحب التذكرة.', ephemeral: true });
                await interaction.channel.permissionOverwrites.delete(targetId).catch(() => {});
                await sendActionLog(interaction.channel.id, 'تم حذف عضو', interaction.user, [
                    { name: '👤 العضو', value: `<@${targetId}>`, inline: true }
                ]);
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('➖ تمت إزالة العضو').setDescription(`تم إزالة <@${targetId}> من التذكرة.`)], components: [managementRow()] });
            }
            if (interaction.customId === 'transfer_member_select') {
                const target = await interaction.guild.members.fetch(targetId).catch(() => null);
                if (!target || !isStaff(target)) return interaction.reply({ content: '❌ يجب اختيار مسؤول لديه أحد رولات الـ Staff المحددة.', ephemeral: true });
                const previousClaimedBy = data.claimedBy;
                data.claimedBy = targetId; data.status = 'قيد المتابعة'; saveTicketData();
                await updateTicketLog(interaction.channel.id);
                const previousResponsible = previousClaimedBy ? `<@${previousClaimedBy}>` : 'لم يكن هناك مسؤول';
                const transferEmbed = new EmbedBuilder()
                    .setColor('#8B0000')
                    .setTitle('👤 تم تغيير مسؤول التذكرة')
                    .setDescription(`تم تغيير مسؤول التذكرة بواسطة ${interaction.user}.`)
                    .addFields(
                        { name: '👤 المسؤول السابق', value: previousResponsible, inline: true },
                        { name: '👤 المسؤول الجديد', value: `<@${targetId}>`, inline: true }
                    )
                    .setTimestamp()
                    .setFooter({ text: 'Elsisy Community • Ticket System' });
                await interaction.channel.send({ embeds: [transferEmbed] });
                await sendActionLog(interaction.channel.id, 'تم نقل مسؤول التذكرة', interaction.user, [
                    { name: '👤 المسؤول السابق', value: previousResponsible, inline: true },
                    { name: '👤 المسؤول الجديد', value: `<@${targetId}>`, inline: true }
                ]);
                return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('👤 تم نقل المسؤول').setDescription(`تم تسليم التذكرة إلى <@${targetId}>.`)], components: [managementRow()] });
            }
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'move_ticket_select') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه الخاصية متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            const type = tickets[interaction.values[0]];
            if (!type?.category) return interaction.reply({ content: '❌ الـ Category غير مضبوط في الإعدادات.', ephemeral: true });
            await interaction.channel.setParent(type.category, { lockPermissions: false });
            const data = ticketData[interaction.channel.id];
            const oldTypeName = data.typeName;
            data.type = interaction.values[0]; data.typeName = type.name; saveTicketData(); await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم نقل التذكرة لقسم آخر', interaction.user, [
                { name: '📂 القسم السابق', value: oldTypeName || 'غير معروف', inline: true },
                { name: '📂 القسم الجديد', value: type.name, inline: true }
            ]);
            return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('📂 تم نقل التذكرة').setDescription(`تم نقل التذكرة إلى قسم **${type.name}**.`)], components: [managementRow()] });
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'status_select') {
            if (!isStaff(interaction.member)) return interaction.reply({ content: '❌ هذه الخاصية متاحة فقط لأعضاء الـ Staff.', ephemeral: true });
            const data = ticketData[interaction.channel.id];
            const oldStatus = data.status;
            data.status = interaction.values[0]; saveTicketData(); await updateTicketLog(interaction.channel.id);
            await sendActionLog(interaction.channel.id, 'تم تغيير حالة التذكرة', interaction.user, [
                { name: '📊 الحالة السابقة', value: oldStatus || 'غير معروف', inline: true },
                { name: '📊 الحالة الجديدة', value: data.status, inline: true }
            ]);
            return interaction.update({ embeds: [new EmbedBuilder().setColor('#8B0000').setTitle('📊 تم تحديث الحالة').setDescription(`الحالة الجديدة: **${data.status}**`)], components: [managementRow()] });
        }
    } catch (error) {
        console.error(error);
        if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: '❌ حدث خطأ غير متوقع.', ephemeral: true }).catch(() => {});
    }
});

client.once('ready', async () => {
    await syncTicketCounter().catch(error => console.error('Ticket counter sync error:', error));
    const commands = [new SlashCommandBuilder().setName('ticket').setDescription('ارسال بانل التذاكر')];
    const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
    try {
        await rest.put(Routes.applicationCommands(client.user.id), { body: commands.map(c => c.toJSON()) });
        console.log('Slash Commands Loaded');
    } catch (e) { console.error('Command deploy error:', e); }
});

client.login(process.env.TOKEN);
