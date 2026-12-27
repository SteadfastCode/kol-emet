<template>
  <Transition name="chat-slide">
    <div
      v-if="open"
      class="chat-panel"
      :class="{ 'sidebar-open': sidebarOpen, resizing: chatDragging }"
      :style="panelStyle"
    >

      <!-- The panel's left edge (KOL-197). The same control the list/detail boundary carries
           (KOL-190): a pointer drag, the arrow keys one step per press, and `Home`/`End` to each
           bound — because a control only a pointer can reach is not shipped (the rule KOL-187 set
           for the block's move handle).

           `role="separator"` with a `tabindex` is the window-splitter pattern, and the value it
           reports is the *panel's* share of the window in percent — the same number the inline
           width is built from and the same one `localStorage` keeps. Left always moves the edge
           left, which on a pane anchored to the right means a *wider* panel; `Home` and `End` go
           to the same two places the arrows would, so the edge still follows the key.

           Not rendered in the mobile single-column mode, where the panel is the whole screen and
           there is no edge to move — the same call the layout's separator makes. -->
      <div
        v-if="!chatSingleColumn"
        ref="separatorEl"
        class="chat-separator"
        :class="{ dragging: chatDragging }"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        :aria-label="CHAT_WIDTH_LABEL"
        :aria-valuenow="chatWidth"
        :aria-valuemin="CHAT_MIN_PCT"
        :aria-valuemax="CHAT_MAX_PCT"
        :title="CHAT_WIDTH_LABEL"
        @pointerdown="onSeparatorPointerDown"
        @keydown.left.prevent="nudgeChat(1, 'Left arrow')"
        @keydown.right.prevent="nudgeChat(-1, 'Right arrow')"
        @keydown.home.prevent="jumpChat('max', 'Home')"
        @keydown.end.prevent="jumpChat('min', 'End')"
      ></div>

      <!-- Backdrop: mobile portrait only — tap outside sidebar to close -->
      <div v-if="sidebarOpen" class="sidebar-backdrop" @click="sidebarOpen = false" />

      <!-- ── Conversation sidebar ─────────────────────────────────────── -->
      <div class="chat-sidebar">
        <div class="sidebar-header">
          <span class="sidebar-title">Conversations</span>
          <button class="icon-btn" title="New conversation" @click="newConversation">＋</button>
        </div>
        <div class="sidebar-list">
          <div
            v-for="conv in conversations"
            :key="conv._id"
            class="convo-item"
            :class="{ active: conv._id === activeConvId }"
            @click="selectConversation(conv)"
          >
            <div class="convo-body">
              <template v-if="editingConvId === conv._id">
                <!-- Escape cancels the rename and the press stops there (see onRenameEscape): the
                     layout owns the app's one global keydown listener and closes the topmost layer
                     with it (KOL-063), so a press left to bubble out of this field would cancel the
                     rename *and* close the whole chat panel under it — one press, two things
                     (KOL-085). -->
                <input
                  :ref="setRenameInput"
                  v-model="editingTitle"
                  class="convo-rename-input"
                  @keydown.enter.prevent="commitRename(conv._id, 'Enter')"
                  @keydown.escape="onRenameEscape"
                  @blur="commitRename(conv._id, 'blur')"
                  @click.stop
                />
              </template>
              <template v-else>
                <div class="convo-title" @dblclick.stop="startRename(conv)">
                  {{ conv.title || 'New conversation' }}
                </div>
                <div class="convo-meta">{{ conv.provider }} · {{ conv.model }}</div>
              </template>
            </div>
            <button
              class="convo-delete"
              title="Delete"
              @click.stop="deleteConv(conv._id)"
            >✕</button>
          </div>
          <div v-if="loadingConvs && conversations.length === 0" class="sidebar-empty">
            Loading…
          </div>
          <div v-else-if="conversations.length === 0 && !convError" class="sidebar-empty">
            No conversations yet
          </div>
          <!-- After the rows, not instead of them: a page that failed keeps
               whatever arrived, and the sentence says the list is short rather
               than empty (KOL-185). -->
          <div v-if="convError" class="sidebar-error">
            <span>{{ convError }}</span>
            <button class="sidebar-retry" @click="loadConversations('Retry in the conversation sidebar')">
              Retry
            </button>
          </div>
        </div>
      </div>

      <!-- ── Main chat ────────────────────────────────────────────────── -->
      <div class="chat-main">
        <!-- Header -->
        <div class="chat-header">
          <button
            class="icon-btn sidebar-toggle"
            :title="sidebarOpen ? 'Hide conversations' : 'Show conversations'"
            @click="sidebarOpen = !sidebarOpen"
          >☰</button>
          <span class="chat-title">AI Chat</span>
          <div class="chat-header-controls">
            <select
              v-if="providers.length"
              v-model="selectedProvider"
              class="provider-select"
              :disabled="streaming || !!activeConvId"
              @change="onProviderChange"
            >
              <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
            <select
              v-if="currentModels.length"
              v-model="selectedModel"
              class="model-select"
              :disabled="streaming"
            >
              <option v-for="m in currentModels" :key="m" :value="m">{{ m }}</option>
            </select>
            <!-- A provider whose models are read from its own server can be
                 configured and still have nothing to offer: a local Ollama
                 that is not running, or running with nothing pulled (KOL-125).
                 Say which, rather than rendering an empty picker that looks
                 like the page is still loading. -->
            <span
              v-else-if="currentProvider"
              class="model-empty"
              title="This provider's models are read from its own server. Pull one (e.g. `ollama pull llama3.2`) and reopen the panel."
            >no models pulled</span>
            <button class="icon-btn" title="New conversation" @click="newConversation">↺</button>
            <button class="icon-btn" title="Close" @click="$emit('close')">✕</button>
          </div>
        </div>

        <!-- No providers configured. A key is no longer the only way in: a
             local model server is configured by its address (KOL-125), and
             telling its owner to "add an API key" is advice for a provider
             they are not using. -->
        <div v-if="!providers.length && !loadingProviders" class="chat-empty">
          No AI providers configured. Add an API key — or a local model server's base
          URL, e.g. OLLAMA_BASE_URL — to the server .env file.
        </div>

        <!-- Messages -->
        <div v-else class="chat-messages" ref="messagesEl">
          <div v-if="messages.length === 0" class="chat-welcome">
            Ask me anything about the wiki. I can look up entities, check relationships, and make edits.
          </div>

          <template v-for="msg in messages" :key="msg.id">
            <div class="chat-msg" :class="msg.role">
              <div class="msg-role">{{ msg.role === 'user' ? 'You' : selectedProviderName }}</div>
              <div v-if="msg.role === 'assistant'" class="msg-content markdown" v-html="renderMessage(msg.content, `assistant message ${msg.id}`)" />
              <div v-else class="msg-content">{{ msg.content }}</div>
            </div>
          </template>

          <!-- Streaming message -->
          <div v-if="streaming" class="chat-msg assistant">
            <div class="msg-role">{{ selectedProviderName }}</div>
            <div class="msg-content markdown" v-html="renderMessage(streamBuffer, 'streaming reply')" />
            <span class="cursor">▋</span>
          </div>

          <!-- Error -->
          <div v-if="error" class="chat-error">{{ error }}</div>
        </div>

        <!-- Input -->
        <div v-if="providers.length" class="chat-input-area">
          <textarea
            v-model="inputText"
            class="chat-input"
            placeholder="Ask about the wiki… (Shift+Enter for new line)"
            rows="3"
            :disabled="streaming"
            @keydown="onKeydown"
          />
          <!-- Nothing to send to: the provider is reachable but has no model.
               The turn would be a 503, so the button says no first. -->
          <button
            class="send-btn"
            :disabled="streaming || !inputText.trim() || !selectedModel"
            @click="sendMessage"
          >
            <span v-if="streaming">…</span>
            <span v-else>Send</span>
          </button>
        </div>
      </div>

    </div>
  </Transition>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { renderMarkdown } from '../lib/markdown.js';
import { getProviders, streamChat } from '../api/chat.js';
import {
  CHAT_MAX_PCT, CHAT_MIN_PCT, CHAT_SIDEBAR_PX, useChatWidth,
} from '../composables/useChatWidth.js';
import {
  listConversations,
  createConversation,
  getConversation,
  renameConversation,
  deleteConversation,
  generateTitle,
  CONVERSATION_PAGE_SIZE,
} from '../api/conversations.js';

/**
 * A model's reply is markdown, and it is rendered as HTML — so it goes through
 * the same parse-then-sanitize as a text block (KOL-176, lib/markdown.js).
 * The reply is not trusted input: it echoes workspace content back, including
 * entities and blocks written by other members of the workspace, and both the
 * settled message and the streaming buffer reach `v-html`.
 *
 * `what` names the message for the drop log, so a reply that rendered short
 * can be told from the one before it.
 */
function renderMessage(text, what) {
  return renderMarkdown(text, { source: what });
}

defineProps({ open: Boolean });
defineEmits(['close']);

// ─── Provider / model state ───────────────────────────────────────────────────

const providers        = ref([]);
const loadingProviders = ref(false);
const selectedProvider = ref('');
const selectedModel    = ref('');

const currentProvider = computed(() =>
  providers.value.find(p => p.id === selectedProvider.value) ?? null
);
const currentModels = computed(() => currentProvider.value?.models ?? []);
const selectedProviderName = computed(() => currentProvider.value?.name ?? 'AI');

function onProviderChange() {
  selectedModel.value = currentProvider.value?.defaultModel ?? '';
}

onMounted(async () => {
  loadingProviders.value = true;
  try {
    providers.value = await getProviders();
    if (providers.value.length) {
      selectedProvider.value = providers.value[0].id;
      // `?? ''` and not the raw value: a discovered provider with nothing
      // pulled sends `defaultModel: null`, and binding null into the select
      // would make `selectedModel` null rather than empty.
      selectedModel.value    = providers.value[0].defaultModel ?? '';
    }
  } catch {
    // silently fail — empty providers list shown
  } finally {
    loadingProviders.value = false;
  }
  await loadConversations();
});

// ─── Sidebar / conversation state ────────────────────────────────────────────

const sidebarOpen   = ref(false);
const conversations = ref([]);
const activeConvId  = ref(null);
const editingConvId = ref(null);
const editingTitle  = ref('');
const renameInput   = ref(null);
const loadingConvs  = ref(false);
const convError     = ref('');

/** A walk that is no longer the current one leaves the list to whoever is. */
let loadToken = 0;

const SESSION_EXPIRED_LOAD = 'Your session has expired. Sign in again to see your conversations.';
const LOAD_FAILED          = 'Could not load your conversations.';
/** A later page that failed: the chats that did arrive are worth keeping. */
const PARTIAL_LOAD_FAILED  = 'Some of your conversations could not be loaded.';

/**
 * A function ref, not `ref="renameInput"`: a plain string ref inside a v-for collects an *array*
 * of the matching elements, so `renameInput.value.focus` was undefined and startRename's focus
 * threw a TypeError inside a nextTick callback, where nothing surfaced it — the field opened
 * without focus and you had to click into it. Only one of these exists at a time (the v-if renders
 * it for the conversation being renamed), so a function ref is the whole fix: it is handed the
 * element itself, and null when the field closes.
 */
function setRenameInput(el) {
  renameInput.value = el;
}

/**
 * The caller's saved chats, a page at a time (KOL-185).
 *
 * `GET /conversations` had no cap and no cursor, and this function asked for it
 * whole: a saved chat is created by every conversation the assistant holds and
 * nothing ages one out, so the response grew for the life of the account.
 *
 * Shaped on `DraftList.vue`'s `load` (and through it on `loadEntities`):
 * append, clear `loadingConvs` after the first page so the sidebar paints while
 * the rest arrives, and record a failed page instead of swallowing it — the
 * chats that did arrive are the only way back into a conversation, and a sidebar
 * that is silently short is indistinguishable from one that is complete.
 *
 * A server from before the cursor answers the bare array however it is asked;
 * the client and the API deploy independently (Netlify and Railway), so a
 * browser on this build can be talking to an older API. Then the array is the
 * whole answer and there is nothing to page.
 *
 * @param {string} source what asked for the walk — what the log reports
 */
async function loadConversations(source = 'GET /conversations on the panel opening') {
  const token = ++loadToken;
  loadingConvs.value = true;
  convError.value = '';
  const collected = [];
  let after = null;
  let pageNo = 0;

  try {
    do {
      const page = await listConversations({ limit: CONVERSATION_PAGE_SIZE, after });
      if (token !== loadToken) {
        chatLog('normal', `discarded page ${pageNo + 1} of the load from ${source}: a newer load owns the sidebar`);
        return;
      }
      pageNo += 1;

      if (Array.isArray(page)) {
        conversations.value = page;
        loadingConvs.value = false;
        chatLog('normal', `load from ${source}: an unpaged bare array of ${page.length} chat(s) — an API from before the page cursor`);
        return;
      }

      collected.push(...page.items);
      // Replaced rather than mutated, so the sidebar repaints on the new array.
      conversations.value = [...collected];
      loadingConvs.value = false;
      after = page.nextAfter;
      chatLog('normal', `load from ${source}: page ${pageNo} brought ${page.items.length} chat(s), ${collected.length} on screen, next ${after ? `${after.updatedAt}/${after._id}` : '(none)'}`);
    } while (after);

    chatLog('normal', `load from ${source}: ${conversations.value.length} chat(s) over ${pageNo} page(s)`);
  } catch (err) {
    if (token !== loadToken) {
      chatLog('normal', `ignored a failed page ${pageNo + 1} from the load from ${source}: a newer load owns the sidebar (${err.message})`);
      return;
    }
    // What is on screen, which is not always what this walk collected: a retry
    // whose own first page fails leaves the previous walk's rows up, and
    // "Could not load your conversations" would be a sentence contradicted by
    // the list above it.
    const onScreen = collected.length || conversations.value.length;
    let message = onScreen ? PARTIAL_LOAD_FAILED : LOAD_FAILED;
    if (err.status === 401) message = SESSION_EXPIRED_LOAD;
    convError.value = message;
    chatLog('light', `load from ${source} failed on page ${pageNo + 1} with ${onScreen} chat(s) on screen: ${err.status ?? 'no status'} ${err.message}`);
  } finally {
    if (token === loadToken) loadingConvs.value = false;
  }
}

async function selectConversation(conv) {
  if (activeConvId.value === conv._id) return;
  try {
    const full = await getConversation(conv._id);
    messages.value = full.messages.map(m => ({ ...m, id: makeId() }));
    activeConvId.value  = conv._id;
    // Restore provider/model from stored conversation
    const p = providers.value.find(p => p.id === full.provider);
    if (p) {
      selectedProvider.value = full.provider;
      selectedModel.value    = full.model;
    }
    // Trigger auto-title refresh in background
    if (full.autoTitle && full.messages.length >= 2) {
      refreshTitle(conv._id);
    }
  } catch (err) {
    error.value = err.message;
  }
}

async function refreshTitle(convId) {
  try {
    const { title } = await generateTitle(convId);
    const idx = conversations.value.findIndex(c => c._id === convId);
    if (idx !== -1) conversations.value[idx].title = title;
  } catch {
    // non-critical — silently ignore
  }
}

function startRename(conv) {
  editingConvId.value = conv._id;
  editingTitle.value  = conv.title || '';
  chatLog('normal', `rename of ${conv._id} started by a double-click on "${conv.title || 'New conversation'}"`);
  nextTick(() => renameInput.value?.focus());
}

/**
 * Escape cancels the rename, and the press stops here.
 *
 * The layout owns the app's one global keydown listener and closes the topmost layer with it
 * (KOL-063, useKeyboardShortcuts.js); a focused text field keeps every key except Escape, because
 * Escape is how you get back out of a field. This input sits inside the chat panel, so a press
 * left to bubble would cancel the rename and then reach that listener, which would find no rename
 * in progress and close the whole panel underneath: one press doing two things (KOL-085). A
 * subtree handler for a key the layout owns therefore has to stop the event, the way the entity
 * editor's tag list does (EntityEditor.vue, onTagsEscape). A second press — nothing left to
 * cancel, nothing bound in here — closes the panel, which is the one-layer-per-press rule intact.
 */
function onRenameEscape(event) {
  event.preventDefault();
  event.stopPropagation();
  chatLog('light', `rename of ${editingConvId.value} cancelled by Escape in the rename input; the press stops here, so the chat panel stays open`);
  chatLog('verbose', `discarded rename text: "${editingTitle.value}"`);
  cancelRename();
}

function cancelRename() {
  editingConvId.value = null;
  editingTitle.value  = '';
}

/** `source` is the thing that ended the rename — 'Enter' or 'blur' — and is what the log reports. */
async function commitRename(convId, source) {
  const title    = editingTitle.value.trim();
  const previous = conversations.value.find(c => c._id === convId)?.title ?? '';
  editingConvId.value = null;
  if (!title) {
    chatLog('normal', `rename of ${convId} by ${source} saved nothing: the field was empty, so "${previous}" stands`);
    return;
  }
  try {
    await renameConversation(convId, title);
    const idx = conversations.value.findIndex(c => c._id === convId);
    if (idx !== -1) {
      conversations.value[idx].title     = title;
      conversations.value[idx].autoTitle = false;
    }
    chatLog('light', `title of ${convId} set by ${source}: "${previous}" -> "${title}"`);
  } catch (err) {
    // Still silent in the UI — the sidebar keeps the old title — but no longer silent in the log.
    chatLog('light', `rename of ${convId} by ${source} to "${title}" failed (${err.message}); "${previous}" stands`);
  }
}

async function deleteConv(convId) {
  try {
    await deleteConversation(convId);
    conversations.value = conversations.value.filter(c => c._id !== convId);
    if (activeConvId.value === convId) {
      messages.value     = [];
      activeConvId.value = null;
    }
  } catch {
    // silently fail
  }
}

// ─── Chat state ───────────────────────────────────────────────────────────────

const messages     = ref([]);
const inputText    = ref('');
const streaming    = ref(false);
const streamBuffer = ref('');
const error        = ref('');
const messagesEl   = ref(null);
let msgCounter = 0;

function makeId() { return ++msgCounter; }

function newConversation() {
  messages.value     = [];
  activeConvId.value = null;
  error.value        = '';
}

watch(
  [() => messages.value.length, streamBuffer],
  async () => {
    await nextTick();
    if (messagesEl.value) {
      messagesEl.value.scrollTop = messagesEl.value.scrollHeight;
    }
  }
);

// ─── Send ─────────────────────────────────────────────────────────────────────

function onKeydown(e) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
}

async function sendMessage() {
  const text = inputText.value.trim();
  if (!text || streaming.value) return;

  error.value    = '';
  inputText.value = '';

  messages.value.push({ id: makeId(), role: 'user', content: text });

  // Build the messages payload (role + content only)
  const payload = messages.value.map(m => ({ role: m.role, content: m.content }));

  // Create a conversation document on first message
  let convId = activeConvId.value;
  if (!convId) {
    try {
      const conv = await createConversation({
        provider: selectedProvider.value,
        model:    selectedModel.value,
      });
      convId             = conv._id;
      activeConvId.value = convId;
      conversations.value.unshift(conv);
    } catch {
      // If creation fails, proceed without persistence
    }
  }

  streaming.value   = true;
  streamBuffer.value = '';

  try {
    const gen = streamChat({
      provider:        selectedProvider.value,
      model:           selectedModel.value,
      messages:        payload,
      conversationId:  convId,
    });

    for await (const event of gen) {
      if (event.type === 'delta') {
        streamBuffer.value += event.content;
      } else if (event.type === 'error') {
        error.value = event.message;
        break;
      } else if (event.type === 'done') {
        break;
      }
    }

    if (streamBuffer.value) {
      messages.value.push({ id: makeId(), role: 'assistant', content: streamBuffer.value });
      // Refresh auto-title after first exchange
      if (convId) refreshTitle(convId);
    }
  } catch (err) {
    error.value = err.message;
  } finally {
    streaming.value    = false;
    streamBuffer.value = '';
  }
}

// ─── The panel's width (KOL-197) ─────────────────────────────────────────────
// The width itself, where it is stored and what may move it all live in the
// composable; what lives here is the edge the reader actually grabs, and the
// two places the number has to reach.
const separatorEl = ref(null);
const {
  width: chatWidth,
  dragging: chatDragging,
  singleColumn: chatSingleColumn,
  startDrag,
  nudge: nudgeChat,
  jumpTo: jumpChat,
} = useChatWidth();

/**
 * The separator's accessible name. It says what moves rather than what the
 * control is: "separator" is already the role, and a name of "Separator" would
 * tell a screen-reader user nothing about which edge this is.
 */
const CHAT_WIDTH_LABEL = 'Resize the chat panel';

/**
 * The panel's own width, and the sidebar inset it is built from.
 *
 * The conversation sidebar *adds* to the stored width instead of replacing it:
 * before this, opening it took the panel from 380px to 560px, so the one number
 * a reader could influence was overwritten by a number they could not. The
 * `calc` keeps the chat column the width they chose and puts the list beside
 * it, which is what "the sidebar is an inset of the panel" means.
 *
 * Inline rather than in the stylesheet so there is one expression to read and
 * one to test; the mobile portrait rule still wins over it, because a
 * stylesheet `!important` beats an inline declaration.
 */
const panelStyle = computed(() => ({
  width: sidebarOpen.value
    ? `calc(${chatWidth.value}% + ${CHAT_SIDEBAR_PX}px)`
    : `${chatWidth.value}%`,
  '--chat-sidebar-width': `${CHAT_SIDEBAR_PX}px`,
}));

/**
 * The layout keeps the detail panel out from under this one with a
 * `margin-right`, and that margin was the same hard-coded 380px the panel was
 * — so a panel the reader widened would have covered the entity they widened
 * it to read about. The width is published on the document root for
 * `WikiLayout`'s rule to read, because the two elements are siblings in the
 * layout and a scoped custom property would not reach across.
 *
 * The *stored* width, without the sidebar inset: the margin did not follow the
 * sidebar before this and does not now — opening the conversation list slides
 * it over the wiki rather than pushing the wiki further away.
 */
const CHAT_WIDTH_PROPERTY = '--chat-panel-width';

watch(chatWidth, (pct) => {
  document.documentElement?.style?.setProperty(CHAT_WIDTH_PROPERTY, `${pct}%`);
}, { immediate: true });

/**
 * Focus is taken explicitly, because the default action is refused. A pointer
 * going down on a 6px gutter would otherwise start a text selection that runs
 * across the panel for the length of the drag — and `preventDefault` on
 * `pointerdown` is also what suppresses the focus the browser would have moved
 * here on its own, so the two go together: a reader who grabs the edge with the
 * mouse can carry on with the arrow keys.
 */
function onSeparatorPointerDown(event) {
  event.preventDefault();
  separatorEl.value?.focus?.();
  startDrag(event);
}

onUnmounted(() => {
  document.documentElement?.style?.removeProperty(CHAT_WIDTH_PROPERTY);
});

// ─── Debug tiers ──────────────────────────────────────────────────────────────
// A rename leaves no trace once the input is gone: a title that changed when it should not have,
// or did not change when it should, looks the same afterwards. The shortcut log cannot fill that
// in either — Escape in this field is now stopped before the global listener sees it (KOL-085) —
// so the panel keeps its own: localStorage `CHAT_PANEL_LOG_LEVEL` ∈ off | light | normal | verbose
// (default light). light names what set a title and what it was before, and reports the press
// this field swallowed. normal adds the renames that started and the ones that saved nothing.
// verbose adds the text a cancelled rename threw away.

const LOG_LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function chatLog(level, msg) {
  let setting = null;
  try { setting = localStorage.getItem('CHAT_PANEL_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LOG_LEVELS[setting] ?? LOG_LEVELS.light) >= LOG_LEVELS[level]) {
    console.log(`[chat:${level}] ${msg}`);
  }
}
</script>

<style scoped>
/* ─── Panel shell ─────────────────────────────────────────────────── */
.chat-panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  /* Written over inline on every render from the stored width (KOL-197); the
     value here is the fallback for a panel that somehow renders without one,
     and is the same CHAT_DEFAULT_PCT the composable falls back to. The
     conversation sidebar is added to it inline, not substituted for it. */
  width: 30%;
  --chat-sidebar-width: 180px;
  z-index: 500;
  display: flex;
  flex-direction: row;
  background: #0f0f0f;
  border-left: 1px solid #1e1e1e;
  box-shadow: -8px 0 32px rgba(0, 0, 0, 0.6);
  transition: width 0.22s ease;
}
/* A drag is hundreds of width changes a second. The 0.22s ease above is for
   the sidebar opening; left on during a drag it makes the edge lag the pointer,
   which reads as the panel fighting back. */
.chat-panel.resizing {
  transition: none;
  cursor: col-resize;
  user-select: none;
}

/* ─── The panel's left edge (KOL-197) ─────────────────────────────── */
.chat-separator {
  flex: 0 0 6px;
  align-self: stretch;
  position: relative;
  cursor: col-resize;
  background: none;
  border: none;
  padding: 0;
  /* The drag is ours: without this a touch drag scrolls the panel instead. */
  touch-action: none;
  z-index: 1;
}
/* The line is drawn on a pseudo-element so the hit target can be wider than it:
   6px of grab area, a 1px-ish line to look at. */
.chat-separator::before {
  content: '';
  position: absolute;
  inset: 0 2px;
  border-radius: 2px;
  background: transparent;
  transition: background 0.12s ease;
}
.chat-separator:hover::before,
.chat-separator.dragging::before {
  background: #2a2a2a;
}
.chat-separator:focus-visible {
  outline: 2px solid #7ab4f5;
  outline-offset: -1px;
}
.chat-separator:focus-visible::before {
  background: #2a2a2a;
}

/* ─── Conversation sidebar ───────────────────────────────────────── */
.chat-sidebar {
  width: 0;
  overflow: hidden;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #080808;
  border-right: 1px solid #1a1a1a;
  transition: width 0.22s ease;
}
/* The one 180 in the component is CHAT_SIDEBAR_PX, handed down inline: the
   panel's width adds the same quantity, and two spellings of it is how the
   sidebar and the room made for it drift apart. */
.sidebar-open .chat-sidebar { width: var(--chat-sidebar-width); }

.sidebar-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 10px 8px;
  border-bottom: 1px solid #1a1a1a;
}

.sidebar-title {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #444;
  white-space: nowrap;
}

.sidebar-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sidebar-empty {
  font-size: 11px;
  color: #2a2a2a;
  text-align: center;
  padding: 16px 8px;
}

/* A page that failed, below whatever rows arrived (KOL-185). */
.sidebar-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  margin: 6px 4px;
  padding: 8px;
  font-size: 11px;
  line-height: 1.4;
  color: #c9a227;
  background: #1a1506;
  border: 1px solid #3a2f0a;
  border-radius: 4px;
}

.sidebar-retry {
  font: inherit;
  color: #e4e4e4;
  background: #1f1f1f;
  border: 1px solid #333;
  border-radius: 3px;
  padding: 3px 8px;
  cursor: pointer;
}
.sidebar-retry:hover { background: #2a2a2a; }

.convo-item {
  display: flex;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 6px 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  min-width: 0;
}
.convo-item:hover { background: #111; }
.convo-item.active { background: #141a20; }

.convo-body { flex: 1; min-width: 0; }

.convo-title {
  font-size: 11px;
  color: #aaa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}
.convo-item.active .convo-title { color: #c8d8e8; }

.convo-meta {
  font-size: 9px;
  color: #333;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 2px;
}

.convo-rename-input {
  width: 100%;
  background: #1a1a1a;
  border: 1px solid #2a2a2a;
  border-radius: 3px;
  color: #e0e0e0;
  font-size: 11px;
  font-family: inherit;
  padding: 2px 4px;
  box-sizing: border-box;
}
.convo-rename-input:focus { outline: none; border-color: #444; }

.convo-delete {
  background: none;
  border: none;
  color: #2a2a2a;
  cursor: pointer;
  font-size: 9px;
  padding: 1px 3px;
  flex-shrink: 0;
  border-radius: 3px;
  line-height: 1;
}
.convo-item:hover .convo-delete { color: #555; }
.convo-delete:hover { color: #e07070 !important; }

/* ─── Main chat ──────────────────────────────────────────────────── */
.chat-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

/* ─── Header ─────────────────────────────────────────────────────── */
.chat-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid #1e1e1e;
  background: #0a0a0a;
  gap: 8px;
}

.sidebar-toggle { color: #333; }
.sidebar-open .sidebar-toggle { color: #555; }

.chat-title {
  font-size: 13px;
  font-weight: 600;
  color: #888;
  white-space: nowrap;
  flex-shrink: 0;
}

.chat-header-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
  justify-content: flex-end;
}

.provider-select,
.model-select {
  background: #161616;
  border: 1px solid #2a2a2a;
  color: #aaa;
  font-size: 11px;
  padding: 3px 6px;
  border-radius: 5px;
  cursor: pointer;
  max-width: 110px;
}
.provider-select:disabled,
.model-select:disabled { opacity: 0.4; cursor: default; }
.provider-select:focus,
.model-select:focus { outline: none; border-color: #444; }

/* Sits where the model picker would, so the header does not reflow when a
   local server comes up with models on it. */
.model-empty {
  font-size: 11px;
  color: #666;
  font-style: italic;
  padding: 3px 6px;
  max-width: 110px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: help;
}

.icon-btn {
  background: none;
  border: none;
  color: #444;
  cursor: pointer;
  font-size: 13px;
  padding: 3px 5px;
  border-radius: 4px;
}
.icon-btn:hover { color: #ccc; background: #1a1a1a; }

/* ─── Messages ───────────────────────────────────────────────────── */
.chat-messages {
  flex: 1;
  overflow-y: auto;
  padding: 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
}

.chat-welcome {
  font-size: 12px;
  color: #3a3a3a;
  text-align: center;
  padding: 20px 10px;
  line-height: 1.6;
}

.chat-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: #3a3a3a;
  text-align: center;
  padding: 24px;
  line-height: 1.6;
}

.chat-msg {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.msg-role {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #3a3a3a;
}
.chat-msg.user .msg-role      { color: #4a6a8a; }
.chat-msg.assistant .msg-role { color: #5a7a5a; }

.msg-content {
  font-size: 13px;
  color: #d4d4d4;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.chat-msg.user .msg-content {
  background: #131a22;
  border: 1px solid #1e2d3d;
  border-radius: 8px;
  padding: 8px 12px;
}

/* Markdown-rendered assistant messages */
.msg-content.markdown { white-space: normal; }
.msg-content.markdown :deep(p)                       { margin: 0 0 0.6em; }
.msg-content.markdown :deep(p:last-child)            { margin-bottom: 0; }
.msg-content.markdown :deep(h1),
.msg-content.markdown :deep(h2),
.msg-content.markdown :deep(h3),
.msg-content.markdown :deep(h4)                      { font-size: 13px; font-weight: 600; color: #e0e0e0; margin: 0.8em 0 0.3em; }
.msg-content.markdown :deep(h1:first-child),
.msg-content.markdown :deep(h2:first-child),
.msg-content.markdown :deep(h3:first-child)          { margin-top: 0; }
.msg-content.markdown :deep(ul),
.msg-content.markdown :deep(ol)                      { padding-left: 1.4em; margin: 0.4em 0; }
.msg-content.markdown :deep(li)                      { margin: 0.2em 0; }
.msg-content.markdown :deep(code)                    { font-family: 'Fira Code', 'Cascadia Code', monospace; font-size: 12px; background: #1a1a1a; border: 1px solid #2a2a2a; border-radius: 3px; padding: 0.1em 0.35em; color: #c8d3e0; }
.msg-content.markdown :deep(pre)                     { background: #141414; border: 1px solid #222; border-radius: 6px; padding: 10px 12px; overflow-x: auto; margin: 0.5em 0; }
.msg-content.markdown :deep(pre code)                { background: none; border: none; padding: 0; font-size: 12px; color: #c8d3e0; }
.msg-content.markdown :deep(blockquote)              { border-left: 3px solid #333; margin: 0.5em 0; padding: 2px 10px; color: #888; }
.msg-content.markdown :deep(strong)                  { color: #e8e8e8; }
.msg-content.markdown :deep(em)                      { color: #bbb; }
.msg-content.markdown :deep(a)                       { color: #7ab4f5; text-decoration: none; }
.msg-content.markdown :deep(a:hover)                 { text-decoration: underline; }
.msg-content.markdown :deep(hr)                      { border: none; border-top: 1px solid #222; margin: 0.6em 0; }

.cursor {
  display: inline-block;
  animation: blink 1s step-end infinite;
  color: #555;
}
@keyframes blink { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }

.chat-error {
  font-size: 12px;
  color: #e07070;
  background: #2a1010;
  border: 1px solid #4a1a1a;
  border-radius: 6px;
  padding: 8px 12px;
}

/* ─── Input ──────────────────────────────────────────────────────── */
.chat-input-area {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px 14px;
  border-top: 1px solid #1e1e1e;
}

.chat-input {
  width: 100%;
  background: #161616;
  border: 1px solid #2a2a2a;
  border-radius: 8px;
  color: #e0e0e0;
  font-family: inherit;
  font-size: 13px;
  padding: 8px 10px;
  resize: none;
  box-sizing: border-box;
  line-height: 1.5;
}
.chat-input:focus       { outline: none; border-color: #444; }
.chat-input::placeholder { color: #3a3a3a; }
.chat-input:disabled    { opacity: 0.5; }

.send-btn {
  align-self: flex-end;
  background: #1a2a3a;
  border: 1px solid #2a4a6a;
  color: #7ab4f5;
  font-size: 12px;
  font-family: inherit;
  padding: 5px 14px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.1s, color 0.1s;
}
.send-btn:hover:not(:disabled) { background: #223344; color: #aad4ff; }
.send-btn:disabled             { opacity: 0.4; cursor: default; }

/* ─── Slide transition ───────────────────────────────────────────── */
.chat-slide-enter-active,
.chat-slide-leave-active { transition: transform 0.25s ease, opacity 0.2s ease; }
.chat-slide-enter-from,
.chat-slide-leave-to     { transform: translateX(100%); opacity: 0; }

/* ─── Mobile portrait ────────────────────────────────────────────── */
.sidebar-backdrop { display: none; }

@media (orientation: portrait) and (max-width: 768px) {
  .chat-panel {
    width: 100% !important;
    left: 0;
    bottom: calc(56px + env(safe-area-inset-bottom, 0px));
  }

  /* Sidebar overlays the chat instead of pushing it */
  .chat-sidebar {
    position: absolute;
    top: 0; left: 0; bottom: 0;
    z-index: 10;
  }
  .chat-panel.sidebar-open .chat-sidebar { width: 200px; }

  /* Translucent backdrop covers the chat content */
  .sidebar-backdrop {
    display: block;
    position: absolute;
    top: 0; left: 0; right: 0; bottom: 0;
    z-index: 9;
    background: rgba(0, 0, 0, 0.5);
  }
}
</style>
