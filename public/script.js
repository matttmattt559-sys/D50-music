const $ = (s) => document.querySelector(s),
  $$ = (s) => document.querySelectorAll(s);
const COOKIE_CHOICE_KEY = "d50_cookie_choice_v1";
const optionalKeys = ["d50_hidden_default_rows","d50_sidebar_collapsed","d50_queue_compact","d50_home_hero_dismissed"];
let cookieChoice = null;
try {
  const saved = JSON.parse(localStorage.getItem(COOKIE_CHOICE_KEY) || "null");
  if (saved && typeof saved.preferences === "boolean" && typeof saved.analytics === "boolean" && Date.now()-saved.at < 180*86400000) cookieChoice=saved;
} catch {}
function prefGet(key) { try { return cookieChoice?.preferences ? localStorage.getItem(key) : null; } catch { return null; } }
function prefSet(key,value) { try { if (cookieChoice?.preferences) localStorage.setItem(key,value); } catch {} }
if (!cookieChoice?.preferences) for (const key of optionalKeys) { try { localStorage.removeItem(key); } catch {} }
function showCookieSettings() {
  $("#cookiePreferences").checked = !!cookieChoice?.preferences;
  $("#cookieAnalytics").checked = !!cookieChoice?.analytics;
  $("#cookieBanner").hidden = false;
}
function saveCookieSettings(preferences,analytics) {
  cookieChoice={preferences,analytics,at:Date.now()};
  try {
    localStorage.setItem(COOKIE_CHOICE_KEY,JSON.stringify(cookieChoice));
    if (!preferences) for (const key of optionalKeys) localStorage.removeItem(key);
  } catch {}
  if (!analytics) listenMeasurement=null;
  $("#cookieBanner").hidden=true;
}
$("#cookieReject").onclick=()=>saveCookieSettings(false,false);
$("#cookieAccept").onclick=()=>saveCookieSettings(true,true);
$("#cookieSave").onclick=()=>saveCookieSettings($("#cookiePreferences").checked,$("#cookieAnalytics").checked);
$("#cookieSettingsSidebar").onclick=showCookieSettings;
if (!cookieChoice) showCookieSettings();

let songs = [],
  savedSongs = [],
  discoveryTracks = new Map(),
  creatorTracks = [],
  creatorPlayback = new Map(),
  creatorId = null,
  categories = [],
  managedUploads = [],
  user = null,
  activeCategory = null,
  queue = [],
  currentId = null,
  nextUpIds = [],
  queueScope = "all";
let manualQueueSlots = Array(4).fill(null);
let queueSlotVersions = Array(4).fill(0), queueSlotRevision = 0;
let shuffleOn = false;
let signupMode = false;
let guestPreviewActive = false;
let categoryDiscoveryIds = [];
let homeCategoryFilter = "all";
let managerAccountFilter = null;
let adminBoostMode = null;
let banAccountTarget = null;
let managerCategoryPriority = null;
let pendingUploads = [];
let pendingUploadsLoading = false;
let pendingPreviewId = null;
const SONG_PAGE_SIZE = 20;
let songPage = 0;
let songsHaveMore = false;
let songsPageLoading = false;
let songCursor = null, catalogGeneration = 0;
let homeChart = [], homeChartState = "loading", homeChartRequest = 0, chartScrollRequested = false;
let homeDiscovery={hall:[],rising:[],gems:[],spotlights:[],gemsAvailable:false};
let sessionToken = localStorage.getItem("d50_session") || "";
const savedGuestListens = Number(
  localStorage.getItem("d50_guest_listens") || 0,
);
let guestListenCount = Number.isFinite(savedGuestListens)
  ? Math.max(0, Math.floor(savedGuestListens))
  : 0;
function cleanText(value, maximumLength) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>&"'`]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maximumLength);
}
function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (cookieChoice?.analytics) headers.set("X-D50-Analytics","yes");
  if (sessionToken) headers.set("Authorization", `Bearer ${sessionToken}`);
  return fetch(url, { credentials: "same-origin", ...options, headers });
}
const sidebar = $("aside");
const sidebarCollapsed =
  prefGet("d50_sidebar_collapsed") === "true";
function setSidebar(collapsed) {
  sidebar.classList.toggle("collapsed", collapsed);
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  $("#sidebarToggle").setAttribute("aria-expanded", String(!collapsed));
  $("#sidebarToggle").setAttribute(
    "aria-label",
    collapsed ? "Expand sidebar" : "Collapse sidebar",
  );
  $("#sidebarToggle").title = collapsed ? "Expand sidebar" : "Collapse sidebar";
  prefSet("d50_sidebar_collapsed", String(collapsed));
}
setSidebar(sidebarCollapsed);
$("#sidebarToggle").onclick = () =>
  setSidebar(!sidebar.classList.contains("collapsed"));
let queueCompact = prefGet("d50_queue_compact") === "true";
function setQueueCompact(compact) {
  queueCompact = Boolean(compact);
  $("#nextUpPanel").classList.toggle("compact", queueCompact);
  document.body.classList.toggle("queue-compact", queueCompact);
  const button = $("#queueLayoutToggle");
  button.setAttribute("aria-pressed", String(queueCompact));
  button.setAttribute(
    "aria-label",
    queueCompact ? "Show queue names" : "Show artwork-only queue",
  );
  button.title = queueCompact
    ? "Show queue names"
    : "Show artwork-only queue";
  prefSet("d50_queue_compact", String(queueCompact));
}
setQueueCompact(queueCompact);
$("#queueLayoutToggle").onclick = () => setQueueCompact(!queueCompact);
const mobileQueueToggle = $("#mobileQueueToggle");
const queueDrawerClose = $("#queueDrawerClose");
const queueDrawerBackdrop = $("#queueDrawerBackdrop");

function setMobileQueueOpen(open, restoreFocus = false) {
  const isOpen = Boolean(open);
  document.body.classList.toggle("mobile-queue-open", isOpen);
  $("#nextUpPanel").classList.toggle("mobile-open", isOpen);
  mobileQueueToggle.setAttribute("aria-expanded", String(isOpen));
  mobileQueueToggle.setAttribute(
    "aria-label",
    isOpen ? "Close Next Up queue" : "Open Next Up queue",
  );
  if (isOpen) queueDrawerClose.focus();
  else if (restoreFocus) mobileQueueToggle.focus();
}

mobileQueueToggle.onclick = () =>
  setMobileQueueOpen(!$("#nextUpPanel").classList.contains("mobile-open"));
queueDrawerClose.onclick = () => setMobileQueueOpen(false, true);
queueDrawerBackdrop.onclick = () => setMobileQueueOpen(false, true);

const MOBILE_SWIPE_CLOSE_THRESHOLD = 150;
const MOBILE_SWIPE_START_REGION = 96;

function attachMobileSwipeToClose(panel, surface, closeView) {
  if (!panel || !surface || surface.dataset.swipeCloseReady === "true") return;
  surface.dataset.swipeCloseReady = "true";
  surface.classList.add("mobile-swipe-surface");

  let startX = 0;
  let startY = 0;
  let distance = 0;
  let tracking = false;
  let dragging = false;

  function clearGestureClasses() {
    surface.classList.remove(
      "swipe-dragging",
      "swipe-resetting",
      "swipe-dismissing",
    );
    surface.style.removeProperty("--swipe-close-y");
  }

  surface.addEventListener(
    "touchstart",
    (event) => {
      if (
        event.touches.length !== 1 ||
        !window.matchMedia("(max-width: 767px)").matches ||
        navigator.maxTouchPoints < 1 ||
        panel.hidden
      )
        return;
      const touch = event.touches[0];
      const bounds = surface.getBoundingClientRect();
      if (touch.clientY > bounds.top + MOBILE_SWIPE_START_REGION) return;
      clearGestureClasses();
      startX = touch.clientX;
      startY = touch.clientY;
      distance = 0;
      tracking = true;
      dragging = false;
    },
    { passive: true },
  );

  surface.addEventListener(
    "touchmove",
    (event) => {
      if (!tracking || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const deltaX = Math.abs(touch.clientX - startX);
      const deltaY = touch.clientY - startY;
      if (!dragging && (deltaY <= 8 || deltaY <= deltaX)) return;
      dragging = true;
      distance = Math.max(0, deltaY);
      surface.classList.add("swipe-dragging");
      surface.style.setProperty("--swipe-close-y", `${distance}px`);
      event.preventDefault();
    },
    { passive: false },
  );

  surface.addEventListener("touchend", (event) => {
    if (!tracking) return;
    if (event.changedTouches.length) {
      distance = Math.max(
        distance,
        event.changedTouches[0].clientY - startY,
      );
    }
    tracking = false;
    surface.classList.remove("swipe-dragging");
    if (dragging && distance > MOBILE_SWIPE_CLOSE_THRESHOLD) {
      surface.classList.add("swipe-dismissing");
      window.setTimeout(() => {
        closeView();
        clearGestureClasses();
      }, 180);
      return;
    }
    surface.classList.add("swipe-resetting");
    surface.style.setProperty("--swipe-close-y", "0px");
    window.setTimeout(clearGestureClasses, 220);
  });

  surface.addEventListener("touchcancel", () => {
    if (!tracking) return;
    tracking = false;
    surface.classList.remove("swipe-dragging");
    surface.classList.add("swipe-resetting");
    surface.style.setProperty("--swipe-close-y", "0px");
    window.setTimeout(clearGestureClasses, 220);
  });
}

function initializeMobileSwipeToClose(root = document) {
  root.querySelectorAll(".modal:not(.blocking)").forEach((modal) => {
    const closeButton = modal.querySelector(".modal-close");
    const surface = modal.querySelector(".modal-card") || modal.firstElementChild;
    if (closeButton && surface)
      attachMobileSwipeToClose(modal, surface, () => closeButton.click());
  });

  const groupModal = $("#groupSubscriptionModal");
  const groupClose = $("#closeGroupSubscription");
  if (groupModal && groupClose)
    attachMobileSwipeToClose(groupModal, groupModal.firstElementChild, () =>
      groupClose.click(),
    );

  const authScreen = $("#authScreen");
  const authClose = $("#authClose");
  if (authScreen && authClose)
    attachMobileSwipeToClose(authScreen, authScreen.querySelector(".auth-card"), () =>
      authClose.click(),
    );

  const queuePanel = $("#nextUpPanel");
  if (queuePanel)
    attachMobileSwipeToClose(queuePanel, queuePanel, () =>
      queueDrawerClose.click(),
    );
}

initializeMobileSwipeToClose();
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("#nextUpPanel").classList.contains("mobile-open"))
    setMobileQueueOpen(false, true);
});
window.addEventListener("resize", () => {
  if (window.innerWidth >= 768) setMobileQueueOpen(false);
});
const audio = $("#audio"),
  fmt = (n) =>
    Number.isFinite(n)
      ? Math.floor(n / 60) + ":" + String(Math.floor(n % 60)).padStart(2, "0")
      : "0:00";
let discoverFilter="all";
$("#discoverFilters").addEventListener("click",event=>{
  const button=event.target.closest("[data-search-filter]");
  if(!button)return;
  discoverFilter=button.dataset.searchFilter;
  discoveryGenre="";discoveryRelated="";clearTimeout(discoveryTimer);loadDiscovery();
});
function view(id) {
  closeSongActionMenu();
  if (id === "upload" && !user) return showAuth(true);
  $$("main > section").forEach((x) => (x.hidden = x.id !== id));
  if (id === "upload") { renderUploadedSongsManager(); if(user?.adminMode==="master")loadAdminCatalog(); maybeShowUploadWarning(); }
  if(id==="home" && songPage>0){renderHomeSongRows(true);updateActiveSong();if(homeChartState==="error")loadHomeChart();}
  if (id === "discover") {clearTimeout(discoveryTimer);loadDiscovery();}
  if (id === "library") { loadFollowingLibrary(); loadPersonalLibrary(); }
}
$$("[data-v]").forEach(b=>b.onclick=()=>{if(b.dataset.v==="discover"){ discoverFilter="all"; $("#query").value="";discoveryGenre="";discoveryRelated=""; }view(b.dataset.v);});
const active = () => queueSongById(currentId);
const queueSongById = (id) =>
  songs.find((song) => song.id === id) ||
  (user?.adminMode==="master" ? adminCatalog.find(song=>song.id===id) : null) ||
  managedUploads.find((song) => song.id === id) || creatorTracks.find((song) => song.id === id) || savedSongs.find((song) => song.id === id) || creatorPlayback.get(id) || discoveryTracks.get(id) || musicTrackCache.get(id);
function queueSongs() {
  return queue
    .map(queueSongById)
    .filter(
      (song) => song && (queueScope !== "songs" || Boolean(song.liked)),
    );
}
function orderedUpcomingCandidates() {
  const scoped = queueSongs();
  const currentIndex = scoped.findIndex((song) => song.id === currentId);
  const rotated = currentIndex < 0
    ? scoped
    : [...scoped.slice(currentIndex + 1), ...scoped.slice(0, currentIndex)];
  const combined = [...rotated, ...songs];
  const seen = new Set();
  return combined.filter((song) => {
    if (!song || song.id === currentId || seen.has(song.id)) return false;
    seen.add(song.id);
    return true;
  });
}
function fillNextUp(preservedIds = [], excludedIds = []) {
  const excluded=new Set(excludedIds);
  // Explicit choices belong to their numbered slots, independently of automatic suggestions.
  // A manual pick may be the current song, and may appear in every slot.
  manualQueueSlots=manualQueueSlots.map(id=>id&&queueSongById(id)?id:null);
  const next=manualQueueSlots.slice();
  if(!currentId){nextUpIds=next;renderNextUp();return;}
  const used=new Set(next.filter(Boolean));
  const candidates=orderedUpcomingCandidates().filter(song=>!excluded.has(song.id)&&!used.has(song.id));
  if(shuffleOn){
    for(let i=candidates.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[candidates[i],candidates[j]]=[candidates[j],candidates[i]];}
  }
  for(let i=0;i<4;i++){const id=preservedIds[i];if(!next[i]&&id&&id!==currentId&&!excluded.has(id)&&!used.has(id)&&queueSongById(id)){next[i]=id;used.add(id);}}
  const picks=[...new Set(candidates.map(song=>song.id).filter(id=>!used.has(id)))];
  const repeatPool=orderedUpcomingCandidates().filter(song=>!excluded.has(song.id)&&!used.has(song.id));
  let repeatIndex=0;
  for(let i=0;i<4;i++)if(!next[i])next[i]=picks.shift()||(repeatPool.length?repeatPool[repeatIndex++%repeatPool.length].id:null);
  nextUpIds=next;renderNextUp();
}
function removeUpcomingAt(index) {
  const removedId=nextUpIds[index];
  if(!removedId)return;
  manualQueueSlots[index]=null;
  queueSlotVersions[index]=++queueSlotRevision;
  // Keep every other slot exactly where it was. Only refill the removed slot.
  nextUpIds[index]=null;
  if(currentId){
    const candidates=orderedUpcomingCandidates().filter(song=>song.id!==removedId&&!nextUpIds.includes(song.id));
    const fallback=orderedUpcomingCandidates().filter(song=>song.id!==removedId);
    const pool=candidates.length?candidates:fallback;
    if(pool.length)nextUpIds[index]=pool[shuffleOn?Math.floor(Math.random()*pool.length):0].id;
  }
  renderNextUp();
}
function injectIntoQueueSlot(song, slotIndex) {
  if(!song||slotIndex<0||slotIndex>3)return;
  creatorPlayback.set(song.id,song);
  manualQueueSlots[slotIndex]=song.id;
  queueSlotVersions[slotIndex]=++queueSlotRevision;
  nextUpIds[slotIndex]=song.id;
  // Replacing a numbered slot must not change any other slot, even duplicates.
  renderNextUp();
}
function createQueueInjector(song) {
  const injector = document.createElement("div");
  injector.className = "queue-injector";
  injector.setAttribute("aria-label", `Choose a queue slot for ${song.title}`);
  const label = document.createElement("span");
  label.textContent = "QUEUE";
  injector.append(label);
  for (let index = 0; index < 4; index += 1) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = String(index + 1);
    button.title = `Put ${song.title} in LIVE QUEUE slot ${index + 1}`;
    button.setAttribute("aria-label", button.title);
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      injectIntoQueueSlot(song, index);
    };
    injector.append(button);
  }
  injector.onclick = (event) => event.stopPropagation();
  return injector;
}
function renderNextUp() {
  const slot = $("#nextUpSlot");
  if (!slot) return;
  slot.innerHTML = "";
  const upcomingSlots = nextUpIds
    .slice(0, 4)
    .map((id, index) => {
      const song = queueSongById(id);
      if (!song) return null;
      return {
        index,
        upcoming: {
          id: String(song.id),
          title: String(song.title || "Untitled track"),
          artist: String(song.uploaderName || song.artist || "D50 Artist"),
        },
      };
    })
    .filter(Boolean)
    .filter((slotItem) => Boolean(slotItem.upcoming));
  if (!upcomingSlots.length) {
    const empty = document.createElement("div");
    empty.className = "next-up-empty";
    empty.innerHTML =
      '<span aria-hidden="true">♫</span><b>Nothing queued yet</b><small>Play a song to build the four-track queue.</small>';
    slot.append(empty);
    return;
  }
  upcomingSlots.forEach(({ upcoming, index }) => {
    const card = document.createElement("article");
    card.className = "next-up-card";
    card.style.setProperty("--queue-index", index);
    card.dataset.songId = upcoming.id;
    const cover = document.createElement("div");
    cover.className = "next-up-cover";
    cover.textContent = "◎";
    const copy = document.createElement("div");
    copy.className = "next-up-copy";
    const label = document.createElement("small");
    label.textContent = `${index + 1} · ${manualQueueSlots[index]===upcoming.id?"YOUR PICK":"UP NEXT"}`;
    const title = document.createElement("b");
    title.textContent = upcoming.title;
    const source = document.createElement("span");
    source.textContent = upcoming.artist;
    copy.append(label, title, source);
    const dismiss = document.createElement("button");
    dismiss.className = "next-up-dismiss";
    dismiss.type = "button";
    dismiss.textContent = "×";
    dismiss.title = `Remove ${upcoming.title} from queue position ${index + 1}`;
    dismiss.setAttribute("aria-label", dismiss.title);
    dismiss.onclick = () => removeUpcomingAt(index);
    card.append(cover, copy, dismiss);
    slot.append(card);
  });
}
function heart() {
  let s = active();
  $("#playerLike").textContent = s?.liked ? "♥" : "♡";
  $("#playerLike").classList.toggle("liked", !!s?.liked);
  $("#playerLike").disabled = !canLikeSongs();
  if (!$("#expandedPlayer").hidden) { $("#expandedLike").textContent=s?.liked?"♥ Liked":"♡ Like"; $("#expandedLike").disabled=!s||!canLikeSongs(); }
  $("#playerLike").title = canLikeSongs()
    ? s?.liked
      ? "Unlike this song"
      : "Like this song"
    : "Premium or Admin access is required to like songs";
}
function canLikeSongs() {
  return Boolean(user?.paid || user?.adminMode);
}
function likeTitle(item, noun = "song") {
  if (!canLikeSongs())
    return `Premium or Admin access is required to like ${noun === "category" ? "categories" : "songs"}`;
  if (item?.ownerId === user?.id)
    return item.liked
      ? `Remove this ${noun} from your favorites (your own vote does not affect its public score)`
      : `Favorite your ${noun} (your own vote does not affect its public score)`;
  return item?.liked ? `Unlike this ${noun}` : `Like this ${noun}`;
}
const LIKE_DEBOUNCE_MS = 2000;
const pendingLikeUpdates = new Map();

function likeUpdateKey(type, itemId) {
  return `${type}:${itemId}`;
}

function setHeartState(button, item, noun = "song") {
  button.textContent = item.liked ? "♥" : "♡";
  button.classList.toggle("liked", Boolean(item.liked));
  button.setAttribute(
    "aria-label",
    `${item.liked ? "Unlike" : "Like"} ${noun === "category" ? item.name : item.title}`,
  );
  button.title = likeTitle(item, noun);
}

function updateSongLikeElements(song) {
  $$('[data-song-id]').forEach((element) => {
    if (element.dataset.songId !== String(song.id)) return;
    element.querySelectorAll(".heart").forEach((button) =>
      setHeartState(button, song),
    );
    element.querySelectorAll(".song-like-count").forEach(
      (counter) => (counter.textContent = Number(song.likedCount || 0)),
    );
    element.querySelectorAll(".manager-like-total").forEach((counter) => {
      const total = Number(song.likedCount || 0);
      counter.textContent = `♥ ${total} public ${total === 1 ? "like" : "likes"}`;
    });
  });
  if (currentId === song.id) heart();
}

function syncSavedSong(song) {
  const index = savedSongs.findIndex((entry) => entry.id === song.id);
  if (song.liked) {
    if (index < 0) savedSongs.unshift(song);
    else savedSongs[index] = song;
  } else if (index >= 0) {
    savedSongs.splice(index, 1);
  }
  renderLibrary();
}

function updateCategoryLikeElements(category) {
  $$('[data-category-id]').forEach((element) => {
    if (element.dataset.categoryId !== String(category.id)) return;
    element
      .querySelectorAll(".category-card-like, .category-pill-like")
      .forEach((button) => setHeartState(button, category, "category"));
    const rankingCount = element.querySelector(".category-ranking-open small");
    if (rankingCount) {
      const total = Number(category.likedCount || 0);
      rankingCount.textContent = `${total} ${total === 1 ? "like" : "likes"}`;
    }
    element.querySelectorAll(".manager-like-total").forEach((counter) => {
      const total = Number(category.likedCount || 0);
      counter.textContent = `♥ ${total} public ${total === 1 ? "like" : "likes"}`;
    });
  });
}

function applyOptimisticLike(state) {
  const affectsPublicCount = state.item.ownerId !== user?.id;
  state.item.liked = state.desiredLiked;
  state.item.likedCount = Math.max(
    0,
    state.confirmedCount +
      (affectsPublicCount
        ? Number(state.desiredLiked) - Number(state.confirmedLiked)
        : 0),
  );
  if (state.type === "song") {
    updateSongLikeElements(state.item);
    syncSavedSong(state.item);
  }
  else updateCategoryLikeElements(state.item);
}

async function flushLikeUpdate(key) {
  const state = pendingLikeUpdates.get(key);
  if (!state || state.inFlight) return;
  state.timer = null;
  if (state.desiredLiked === state.confirmedLiked) {
    pendingLikeUpdates.delete(key);
    return;
  }
  state.inFlight = true;
  const sentLiked = state.desiredLiked;
  const path = state.type === "song"
    ? `/api/songs/${state.item.id}/like`
    : `/api/categories/${state.item.id}/like`;
  let response;
  try {
    response = await apiFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ liked: sentLiked }),
    });
  } catch (error) {
    state.item.liked = state.confirmedLiked;
    state.item.likedCount = state.confirmedCount;
    if (state.type === "song") {
      updateSongLikeElements(state.item);
      syncSavedSong(state.item);
    } else updateCategoryLikeElements(state.item);
    pendingLikeUpdates.delete(key);
    alert("The like could not be saved. Check your connection and try again.");
    return;
  }
  if (!response.ok) {
    state.item.liked = state.confirmedLiked;
    state.item.likedCount = state.confirmedCount;
    if (state.type === "song") {
      updateSongLikeElements(state.item);
      syncSavedSong(state.item);
    } else updateCategoryLikeElements(state.item);
    pendingLikeUpdates.delete(key);
    return handleLocked(response);
  }
  const updated = await response.json();
  state.confirmedLiked = Boolean(updated.liked);
  state.confirmedCount = Number(updated.likedCount || 0);
  state.inFlight = false;
  if (state.desiredLiked === state.confirmedLiked) {
    state.item.liked = state.confirmedLiked;
    state.item.likedCount = state.confirmedCount;
    if (state.type === "song") {
      updateSongLikeElements(state.item);
      syncSavedSong(state.item);
    } else updateCategoryLikeElements(state.item);
    pendingLikeUpdates.delete(key);
    return;
  }
  applyOptimisticLike(state);
  const remainingDelay = Math.max(
    0,
    LIKE_DEBOUNCE_MS - (Date.now() - state.lastClickAt),
  );
  state.timer = window.setTimeout(() => flushLikeUpdate(key), remainingDelay);
}

function queueOptimisticLike(item, type) {
  const key = likeUpdateKey(type, item.id);
  let state = pendingLikeUpdates.get(key);
  if (!state) {
    state = {
      type,
      item,
      confirmedLiked: Boolean(item.liked),
      confirmedCount: Number(item.likedCount || 0),
      desiredLiked: Boolean(item.liked),
      lastClickAt: 0,
      timer: null,
      inFlight: false,
    };
    pendingLikeUpdates.set(key, state);
  }
  state.desiredLiked = !state.desiredLiked;
  state.lastClickAt = Date.now();
  if (state.timer) window.clearTimeout(state.timer);
  applyOptimisticLike(state);
  if (!state.inFlight && state.desiredLiked === state.confirmedLiked) {
    pendingLikeUpdates.delete(key);
    return;
  }
  state.timer = window.setTimeout(() => flushLikeUpdate(key), LIKE_DEBOUNCE_MS);
}

function like(song) {
  if (!user) return showAuth(true);
  if (!canLikeSongs()) return showPremium();
  queueOptimisticLike(song, "song");
}
function mediaArtworkUrl(song) {
  if (!song?.coverUrl) return "";
  try {
    return new URL(song.coverUrl, window.location.origin).href;
  } catch {
    return "";
  }
}

function updateMediaSessionMetadata(song) {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined" || !song)
    return;
  const category = categories.find((entry) =>
    (song.categoryIds || []).includes(entry.id),
  );
  const artworkUrl = mediaArtworkUrl(song);
  navigator.mediaSession.metadata = new MediaMetadata({
    title: song.title || "Untitled track",
    artist: song.uploaderName || song.artist || "D50 Artist",
    album: category?.name || song.album || "D50 Music",
    artwork: artworkUrl ? [{ src: artworkUrl }] : [],
  });
}

function updateMediaSessionPlaybackState() {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.playbackState = audio.paused ? "paused" : "playing";
}

// Count actual forward playback time rather than the seek position.
let listenMeasurement = null;
let playbackRequest = 0;
function measureCreatorListen() {
  const state = listenMeasurement;
  if (!cookieChoice?.analytics || !state || state.songId !== currentId || state.listenerId !== user?.id || !state.ticket || state.sending || state.done) return;
  const now = performance.now(), position = audio.currentTime;
  if (!audio.paused && !audio.seeking && state.lastAt !== null) {
    const seconds = position - state.lastPosition;
    const wall = (now - state.lastAt) / 1000;
    if (seconds > 0 && wall > 0 && seconds <= wall * Math.max(1, audio.playbackRate) + 0.25)
      state.seconds += Math.min(seconds, wall);
  }
  state.lastAt = now; state.lastPosition = position;
  if (state.seconds < 30 || now < (state.retryAfter || 0)) return;
  state.sending = true;
  apiFetch("/api/creator/listen-complete", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticket: state.ticket }),
  }).then(response => {
    if (response.ok || response.status === 404) state.done = true;
    else state.retryAfter = performance.now() + 5000;
  }).catch(() => { state.retryAfter = performance.now() + 5000; })
    .finally(() => { state.sending = false; });
}
for (const event of ["pause", "seeking", "seeked", "waiting", "playing"])
  audio.addEventListener(event, () => { if (listenMeasurement) listenMeasurement.lastAt = null; });
audio.addEventListener("timeupdate", measureCreatorListen);

// Playback deadlines are wall-clock based; automatic track changes never count as activity.
const INACTIVITY_LIMIT_MS = 60 * 60 * 1000;
let lastPlaybackActivity = 0, playbackStopReason = "", sleepDeadline = 0, sleepEndOfTrack = false;
let sleepFadeVolume = null;
function restoreSleepVolume() {
  if(sleepFadeVolume !== null) { audio.volume=sleepFadeVolume; sleepFadeVolume=null; }
}
function updatePlaybackNotice() {
  const message=playbackStopReason==="idle"?"Paused after 1 hour of inactivity. Press Play or choose a song to continue.":
    playbackStopReason==="sleep"?"Sleep timer finished. Press Play to continue.":"";
  $("#playbackNotice").textContent=message;
  $("#playbackNotice").hidden=!message;
  $("#expandedPlaybackNotice").textContent=message;
  $("#expandedPlaybackNotice").hidden=!message;
}
function cancelSleepTimer() {
  sleepDeadline=0;sleepEndOfTrack=false;restoreSleepVolume();
  $("#sleepTimerChoice").value="off";
}
function recordPlaybackActivity() {
  if(!checkPlaybackDeadline() && !playbackStopReason) lastPlaybackActivity=Date.now();
}
function beginManualPlayback() {
  lastPlaybackActivity=Date.now();playbackStopReason="";
  updatePlaybackNotice();
}
function stopForDeadline(reason) {
  if(playbackStopReason) return;
  playbackStopReason=reason;
  // Invalidate a pending permission response so it cannot restart playback.
  playbackRequest++;
  cancelSleepTimer();
  audio.pause();
  updatePlaybackNotice();
}
function checkPlaybackDeadline(now=Date.now(), ended=false) {
  if(playbackStopReason) return true;
  if(sleepDeadline && now>=sleepDeadline || ended && sleepEndOfTrack) {
    stopForDeadline("sleep");return true;
  }
  if(lastPlaybackActivity && now-lastPlaybackActivity>=INACTIVITY_LIMIT_MS && (!audio.paused||ended)) {
    stopForDeadline("idle");return true;
  }
  if(sleepDeadline && !audio.paused && sleepDeadline-now<=10000) {
    if(sleepFadeVolume===null)sleepFadeVolume=audio.volume;
    audio.volume=Math.max(0,sleepFadeVolume*(sleepDeadline-now)/10000);
  }
  return false;
}
function resetPlaybackTimers() {
  playbackRequest++;lastPlaybackActivity=0;playbackStopReason="";
  cancelSleepTimer();updatePlaybackNotice();
}
for(const type of ["pointerdown","keydown","wheel","touchstart"]) {
  document.addEventListener(type,event=>{if(event.isTrusted)recordPlaybackActivity();},{passive:true,capture:true});
}
setInterval(()=>{
  checkPlaybackDeadline();
  const remaining=sleepDeadline?Math.max(0,Math.ceil((sleepDeadline-Date.now())/1000)):0;
  $("#sleepTimerStatus").textContent=sleepEndOfTrack?"Stops at the end of this song":sleepDeadline?"Stops in "+fmt(remaining):"Sleep timer off";
},1000);
document.addEventListener("visibilitychange",()=>checkPlaybackDeadline());
window.addEventListener("pageshow",()=>checkPlaybackDeadline());
$("#sleepTimerChoice").onchange=()=>{
  const choice=$("#sleepTimerChoice").value;
  if(choice==="off"){cancelSleepTimer();return;}
  restoreSleepVolume();
  sleepEndOfTrack=choice==="end";sleepDeadline=sleepEndOfTrack?0:Date.now()+Number(choice)*60000;
  if(playbackStopReason){cancelSleepTimer();$("#sleepTimerStatus").textContent="Start playback before setting a timer.";}
};

function startSongAudio(s, scope, scopeName, preservedUpcoming, options={}) {
  creatorPlayback = new Map([...nextUpIds.map(id=>[id,queueSongById(id)]).filter(([,song])=>song),...scope.map(song => [song.id, song])]);
  queue = scope.map((song) => song.id);
  queueScope = scopeName;
  // Shift the queue only when Next actually consumes its first available slot.
  // If a listener replaced that slot during an async permission check, keep the new choice.
  const consumed=options.consumeQueueIndex;
  if(Number.isInteger(consumed)&&nextUpIds[consumed]===s.id&&(options.consumeQueueVersion===undefined||options.consumeQueueVersion===queueSlotVersions[consumed])){
    manualQueueSlots=manualQueueSlots.slice(consumed+1).concat(Array(consumed+1).fill(null));
    queueSlotVersions=queueSlotVersions.slice(consumed+1).concat(Array(consumed+1).fill(0));
    preservedUpcoming=nextUpIds.slice(consumed+1);
  }else if(Number.isInteger(consumed))preservedUpcoming=nextUpIds;
  currentId = s.id;
  audio.loop=false;
  audio.preload="none";
  audio.src = s.url;
  updateMediaSessionMetadata(s);
  $("#now").textContent = s.title;
  $("#nowArtist").textContent=s.uploaderName||"D50 Artist";
  const expand = $("#expandPlayer");
  expand.replaceChildren("◎");
  if (s.coverUrl) {
    const cover = document.createElement("img");
    cover.src = s.coverUrl; cover.alt = "";
    expand.replaceChildren(cover);
  }
  syncExpandedPlayer();
  fillNextUp(Array.isArray(preservedUpcoming) ? preservedUpcoming : nextUpIds);
  heart();
  updateActiveSong();

  // Keep src assignment and play() in the same synchronous execution block.
  // This is important for iOS/WebKit when advancing while the screen is locked.
  const playback = audio.play();
  if (playback?.catch)
    playback.catch((error) => {
      console.warn("Song playback could not start:", s.url, error.message);
      if (currentId === s.id)
        $("#now").textContent = `Cannot play ${s.title} — check the audio file`;
    });
}
audio.addEventListener("error", () => {
  const song = active();
  if (!song) return;
  console.error("Song audio could not load:", song.url, audio.error?.code);
  $("#now").textContent = `Cannot play ${song.title} — check the audio file`;
});

async function play(
  s,
  scope = songs,
  scopeName = "all",
  preservedUpcoming = null,
  options = {},
) {
  if(options.automatic) {if(checkPlaybackDeadline(Date.now(),true)) return;}
  else beginManualPlayback();
  const requestNumber = ++playbackRequest;
  const listenerId = user?.id;
  listenMeasurement = null;
  const immediateBackgroundTransition = Boolean(options.immediateBackgroundTransition);
  if (!user && guestListenCount >= 5) return showAccountGate();
  if (immediateBackgroundTransition && user)
    startSongAudio(s, scope, scopeName, preservedUpcoming, options);

  if (!user) {
    if (guestListenCount >= 5) return showAccountGate();
    guestListenCount += 1;
    guestPreviewActive = true;
    localStorage.setItem("d50_guest_listens", String(guestListenCount));
    $("#trialTimer").textContent = `${Math.max(0,5-guestListenCount)} of 5 free listens left`;
    $("#topAccess").textContent = `Guest · ${Math.max(0,5-guestListenCount)}/5 * 10sec`;
  } else {
    let permission;
    try {
      permission = await apiFetch("/api/listens/" + s.id, {
        method: "POST",
      });
    } catch (error) {
      if (requestNumber !== playbackRequest) return;
      if (immediateBackgroundTransition) audio.pause();
      alert("The listening request failed. Check your connection and try again.");
      return;
    }
    if (requestNumber !== playbackRequest || user?.id !== listenerId) return;
    if (!permission.ok) {
      if (immediateBackgroundTransition) audio.pause();
      return handleLocked(permission);
    }
    const profile = await permission.json();
    if (requestNumber !== playbackRequest || user?.id !== listenerId) return;
    const { creatorListenTicket, ...account } = profile;
    user = account;
    if (creatorListenTicket)
      listenMeasurement = { ticket: creatorListenTicket, songId: s.id, listenerId, seconds: 0, lastAt: null, lastPosition: 0 };
    guestPreviewActive = false;
    updateProfile();
  }
  if(playbackStopReason || requestNumber!==playbackRequest || (options.automatic && checkPlaybackDeadline())) return;
  if (!immediateBackgroundTransition || !user)
    startSongAudio(s, scope, scopeName, preservedUpcoming, options);
  if (user?.recentHistoryEnabled && requestNumber===playbackRequest) {
    const owner=user.id;
    const remember=()=>{
      if(user?.id!==owner||!user.recentHistoryEnabled||currentId!==s.id||requestNumber!==playbackRequest)return;
      apiFetch("/api/library/recent",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({songId:s.id})}).catch(()=>{});
    };
    if (!audio.paused && audio.readyState>=3) remember();
    else audio.addEventListener("playing",remember,{once:true});
  }
}
function toggleSong(s, scope = songs, scopeName = "all") {
  if (currentId === s.id && audio.src) {
    if (!user && !guestPreviewActive) return play(s, scope, scopeName);
    if (audio.paused) { beginManualPlayback(); if(audio.ended)audio.currentTime=0; audio.play().catch(()=>{}); }
    else audio.pause();
    return;
  }
  play(s, scope, scopeName);
}
function updateActiveSong() {
  $$("[data-song-id]").forEach((element) =>
    element.classList.toggle(
      "active-song",
      element.dataset.songId === String(currentId),
    ),
  );
  updateInlinePlayButtons();
}
function updateInlinePlayButtons() {
  const playing = !audio.paused && !audio.ended;
  $$("[data-song-id]").forEach((element) => {
    const isPlaying = element.dataset.songId === String(currentId) && playing;
    const title = element.querySelector("b");
    let equalizer = title?.querySelector(".playing-equalizer");
    if (isPlaying && title && !equalizer) {
      equalizer = document.createElement("span");
      equalizer.className = "playing-equalizer";
      equalizer.setAttribute("aria-label", "Now playing");
      equalizer.innerHTML = "<i></i><i></i><i></i>";
      title.append(equalizer);
    } else if (!isPlaying && equalizer) {
      equalizer.remove();
    }
    const rowButton = element.querySelector(".inline-play");
    const cardButton = element.querySelector(".card-play");
    [rowButton, cardButton]
      .filter(Boolean)
      .forEach((button) => {
        button.textContent = isPlaying ? "⏸" : "▶";
        button.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
      });
  });
}
function setCreatorByline(el, song) {
  el.replaceChildren();
  const name = document.createElement("button");
  name.type = "button";
  name.className = "creator-link";
  name.textContent = (song.uploaderName || "D50 Artist") + (song.artistVerified ? " ✓" : "");
  const id = song.ownerId || song.uploadedBy;
  name.disabled = !id;
  name.onclick = (event) => { event.stopPropagation(); if (id) openCreator(id); };
  el.append(name, document.createTextNode((song.genre ? " · "+song.genre : "")+(song.aiGenerated ? ` · AI-assisted${song.aiTool ? " · " + song.aiTool : ""}` : " · AI not declared")));
}
let creatorRequest = 0;
async function openCreator(id) {
  const request = ++creatorRequest;
  view("creator");
  $("#creatorProfileForm").hidden = true;
  $("#creatorAnalytics").hidden = true;
  $("#creatorAvatar").hidden = true;
  $("#creatorVerifiedBadge").hidden=true;
  $("#creatorFollow").hidden = true;
  $("#creatorFollowerCount").textContent = "";
  $("#creatorName").textContent = "Loading artist…";
  $("#creatorBio").textContent = "";
  $("#creatorTrackCount").textContent = "";
  $("#creatorMessage").textContent = "";
  $("#creatorSongs").replaceChildren();
  $("#creatorReleases").replaceChildren();
  $("#createRelease").hidden=true;
  $("#copyCreatorLink").disabled = true;
  $("#creatorQr").disabled=true;
  try {
    const response = await apiFetch("/api/creators/" + encodeURIComponent(id), { cache: "no-store" });
    const data = await response.json();
    if (request !== creatorRequest || $("#creator").hidden) return;
    if (!response.ok) throw new Error(data.error || "Artist unavailable.");
    creatorId = id;
    creatorTracks = data.songs.map(song => songs.find(item => item.id === song.id) || song);
    const profile = data.profile;
    $("#creatorName").textContent = profile.name;
    $("#creatorVerifiedBadge").hidden=!profile.verified;
    $("#creatorBio").textContent = profile.bio || "No bio yet.";
    $("#creatorFollowerCount").textContent = `${data.followers || 0} followers`;
    const follow = $("#creatorFollow");
    follow.hidden = user?.id === id || !!user?.banned;
    follow.textContent = data.following ? "Unfollow" : "Follow";
    follow.onclick = async () => {
      if (!user) return showAccountGate();
      follow.disabled = true;
      const followerId=user.id;
      try {
        const response = await apiFetch("/api/creators/" + encodeURIComponent(id) + "/follow", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({follow:!data.following})});
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Unable to follow artist.");
        if (creatorId !== id || user?.id !== followerId || request !== creatorRequest) return;
        data.following=result.following;
        user.followedCreatorIds=[...new Set([...(user.followedCreatorIds||[]).filter(value=>value!==id),...(result.following?[id]:[])])];
        follow.textContent=result.following?"Unfollow":"Follow";
        $("#creatorFollowerCount").textContent=`${result.followers} followers`;
      } catch(error){$("#creatorMessage").textContent=error.message;}
      finally{follow.disabled=false;}
    };
    $("#creatorTrackCount").textContent = `${creatorTracks.length} published songs`;
    if (profile.imageUrl) { $("#creatorAvatar").src = profile.imageUrl; $("#creatorAvatar").hidden = false; }
    $("#copyCreatorLink").disabled = false;
    $("#creatorQr").disabled=false;$("#creatorQr").onclick=()=>openSharePanel("artist",id,profile.name);
    if (user?.id === id && !user.banned) {
      $("#creatorProfileForm").reset();
      $("#creatorEditName").value = profile.name;
      $("#creatorEditBio").value = profile.bio;
      $("#creatorProfileForm").hidden = false;
      $("#creatorAnalytics").hidden = false;
      loadCreatorAnalytics();
      loadCreatorOverview(id);
      loadCreatorEarnings(id);
    }
    rows($("#creatorSongs"), creatorTracks);
    renderReleases($("#creatorReleases"),data.releases||[]);
    $("#createRelease").hidden=user?.id!==id||!!user?.banned;
    $("#createRelease").onclick=()=>openReleaseEditor(null);
  } catch (error) {
    if (request !== creatorRequest) return;
    $("#creatorName").textContent = "Artist unavailable";
    $("#creatorMessage").textContent = error.message;
  }
}
async function loadCreatorOverview(owner){
  const panel=$("#creatorOverview"),milestones=$("#creatorMilestones");
  panel.replaceChildren();milestones.replaceChildren();
  try{
    const data=await musicApi("/api/creator/overview");
    if(user?.id!==owner||creatorId!==owner||$("#creator").hidden)return;
    for(const [label,value] of [["Followers",data.followers],["Published tracks",data.tracks],["Releases",data.releases],["Public likes",data.likes],["Streams · 30 days",data.streams]]){
      const box=document.createElement("div"),caption=document.createElement("small"),number=document.createElement("strong");
      caption.textContent=label;number.textContent=Number(value).toLocaleString();box.append(caption,number);panel.append(box);
    }
    for(const [label,value,target] of [["First track",data.tracks,1],["First release",data.releases,1],["10 followers",data.followers,10],["100 likes",data.likes,100],["1,000 streams in 30 days",data.streams,1000]]){
      const item=document.createElement("div");item.className="creator-milestone"+(value>=target?" achieved":"");
      const title=document.createElement("strong");title.textContent=(value>=target?"✓ ":"")+label;
      const meter=document.createElement("progress");meter.max=target;meter.value=Math.min(value,target);meter.setAttribute("aria-label",label);
      const count=document.createElement("small");count.textContent=`${Math.min(value,target)} / ${target}`;item.append(title,meter,count);milestones.append(item);
    }
  }catch(error){if(user?.id===owner&&creatorId===owner)panel.textContent=error.message;}
}
let notificationRequest=0;
async function refreshNotifications(renderList=false){
  const owner=user?.id;if(!owner)return;
  const request=++notificationRequest;
  try{
    const data=await musicApi("/api/notifications");
    if(request!==notificationRequest||user?.id!==owner)return;
    $("#notificationCount").textContent=data.unread?String(Math.min(99,data.unread))+(data.unread>99?"+":""):"";
    if(!renderList||$("#notifications").hidden)return;
    const list=$("#notificationList");list.replaceChildren();$("#notificationStatus").textContent="";
    for(const item of data.items){
      const button=document.createElement("button");button.type="button";button.className="notification-row"+(item.unread?" unread":"");
      const text=document.createElement("strong");text.textContent=item.text;const at=document.createElement("small");at.textContent=new Date(item.at).toLocaleString();button.append(text,at);
      button.onclick=()=>{if(item.releaseId)openRelease(item.releaseId);else if(item.artistId)openCreator(item.artistId);else if(item.privacy)$("#privacyControls").click();};list.append(button);
    }
    if(!data.items.length)list.textContent="No updates in the last 30 days.";
  }catch(error){if(renderList&&request===notificationRequest)$("#notificationStatus").textContent=error.message;}
}
$("#notificationButton").onclick=()=>{view("notifications");refreshNotifications(true);};
$("#refreshNotifications").onclick=()=>refreshNotifications(true);
$("#markNotificationsRead").onclick=async()=>{try{await musicApi("/api/notifications/read","POST",{});refreshNotifications(true);}catch(error){$("#notificationStatus").textContent=error.message;}};
setInterval(()=>{if(user&&!document.hidden)refreshNotifications(!$("#notifications").hidden);},60000);
const creatorMoney = ore => (ore / 100).toFixed(2) + " DKK";
async function loadCreatorEarnings(owner) {
  const panel = $("#creatorMusicEarnings");
  panel.replaceChildren();
  try {
    const response = await apiFetch("/api/creator/earnings", { cache: "no-store" });
    const data = await response.json();
    if (user?.id !== owner || creatorId !== owner) return;
    if (!response.ok) throw new Error(data.error || "Earnings unavailable.");
    panel.textContent = data.length ? "" : "No monthly revenue pools have been published for you yet.";
    for (const award of data) {
      const line = document.createElement("p");
      line.textContent = `${award.month} · ${award.streams} streams · ${creatorMoney(award.amount_ore)} · ${award.paid_at ? "Paid" : award.approved_at ? "Approved, awaiting payment" : "Pending review"}`;
      panel.append(line);
    }
  } catch (error) { if (user?.id === owner && creatorId === owner) panel.textContent = error.message; }
}
let analyticsRequest = 0;
async function loadCreatorAnalytics() {
  const request = ++analyticsRequest;
  const owner = user?.id;
  const days = $("#creatorAnalyticsRange").value;
  $("#creatorAnalyticsStatus").textContent = "Loading statistics…";
  for (const key of ["Streams", "Listeners", "Likes"]) $("#creatorAnalytics" + key).textContent = "—";
  $("#creatorAnalyticsTracks").replaceChildren();
  try {
    const response = await apiFetch("/api/creator/analytics?days=" + days, { cache: "no-store" });
    const data = await response.json();
    if (request !== analyticsRequest || user?.id !== owner || creatorId !== owner || $("#creator").hidden) return;
    if (!response.ok) throw new Error(data.error || "Statistics unavailable.");
    $("#creatorAnalyticsStreams").textContent = data.streams.toLocaleString();
    $("#creatorAnalyticsListeners").textContent = data.listeners.toLocaleString();
    $("#creatorAnalyticsLikes").textContent = data.tracks.reduce((sum, track) => sum + track.likes, 0).toLocaleString();
    $("#creatorAnalyticsStatus").textContent = data.tracks.length ? "" : "Upload a song to get started.";
    for (const track of data.tracks) {
      const row = document.createElement("tr");
      for (const value of [track.title, track.streams, track.listeners, track.likes]) {
        const cell = document.createElement("td"); cell.textContent = value; row.append(cell);
      }
      $("#creatorAnalyticsTracks").append(row);
    }
  } catch (error) {
    if (request === analyticsRequest && user?.id === owner) $("#creatorAnalyticsStatus").textContent = error.message;
  }
}
$("#creatorAnalyticsRange").onchange = loadCreatorAnalytics;
$("#creatorAnalyticsRefresh").onclick = loadCreatorAnalytics;
$("#copyCreatorLink").onclick = async () => {
  if (!creatorId) return;
  const url = new URL("/", location.origin);
  url.searchParams.set("artist", creatorId);
  try { await navigator.clipboard.writeText(url.href); $("#creatorMessage").textContent = "Artist link copied."; }
  catch { prompt("Copy artist link", url.href); }
};
$("#creatorProfileForm").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const response = await apiFetch("/api/creator/profile", { method: "POST", body: new FormData(form) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Profile update failed.");
    if (!user || user.id !== data.id) return;
    user.creatorProfile = data;
    updateHeaderArtistProfile();
    await load();
    await openCreator(data.id);
    $("#creatorMessage").textContent = "Profile saved.";
  } catch (error) { $("#creatorMessage").textContent = error.message; }
  finally { button.disabled = false; }
};
const musicTrackCache=new Map();
let historyRequest=0;
function hydrateMusicTracks(items) {
  return items.map(song=>{
    const existing=queueSongById(song.id);
    const value=existing||song;
    if(existing&&!pendingLikeUpdates.has(likeUpdateKey("song",song.id)))Object.assign(value,song);
    musicTrackCache.set(song.id,value);return value;
  });
}
async function musicApi(path,method="GET",body) {
  const response=await apiFetch(path,{method,cache:"no-store",...(body?{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||"Playlist request failed.");
  return data;
}
async function loadPersonalLibrary(){
  const request=++historyRequest,owner=user?.id;
  const recent=$("#recentlyPlayedSongs");recent.replaceChildren();
  $("#clearRecentlyPlayed").hidden=!owner;
  $("#recentHistoryLabel").hidden=!owner;$("#recentHistoryToggle").checked=!!user?.recentHistoryEnabled;
  if(!owner){recent.textContent="Sign in for listening history.";return;}
  try{
    const tracks=await musicApi("/api/library/recent");
    if(request!==historyRequest||user?.id!==owner)return;
    rows(recent,hydrateMusicTracks(tracks));if(!tracks.length)recent.textContent=user?.recentHistoryEnabled?"No recent tracks yet.":"Listening history is off. Enable it above if you want to save recent tracks.";
  }catch(error){if(request===historyRequest&&user?.id===owner)recent.textContent=error.message;}
}
$("#recentHistoryToggle").onchange=async event=>{
  const input=event.currentTarget,owner=user?.id;
  if(!owner)return;
  input.disabled=true;
  try{
    const result=await musicApi("/api/library/recent/settings","POST",{enabled:input.checked});
    if(user?.id===owner){user.recentHistoryEnabled=result.enabled;loadPersonalLibrary();}
  }catch(error){input.checked=!!user?.recentHistoryEnabled;alert(error.message);}
  finally{input.disabled=false;}
};
$("#clearRecentlyPlayed").onclick=async()=>{if(!confirm("Clear your recently played history?"))return;try{await musicApi("/api/library/recent","DELETE");loadPersonalLibrary();}catch(error){alert(error.message);}};
let activeRelease=null, releaseRequest=0, editedRelease=null, releaseSelection=[], releaseAvailable=[];
function renderReleases(container,items){
  container.replaceChildren();
  for(const item of items){
    const button=document.createElement("button");button.type="button";button.className="release-card";
    if(item.coverUrl){const image=document.createElement("img");image.src=item.coverUrl;image.alt="";button.append(image);}
    else{const placeholder=document.createElement("span");placeholder.className="release-placeholder";placeholder.textContent="♫";button.append(placeholder);}
    const title=document.createElement("strong");title.textContent=item.title;
    const meta=document.createElement("small");meta.textContent=`${item.type.toUpperCase()} · ${item.releaseDate} · ${item.trackCount} tracks`;
    const artist=document.createElement("small");artist.textContent=item.artistName;
    button.append(title,meta,artist);button.onclick=()=>openRelease(item.id);container.append(button);
  }
  if(!items.length)container.textContent="No releases yet.";
}
async function loadDiscoverReleases(){
  const container=$("#discoverReleases");
  try{const data=await musicApi("/api/releases");if(!$("#discover").hidden)renderReleases(container,data);}
  catch(error){container.textContent=error.message;}
}
async function openRelease(id){
  const request=++releaseRequest,owner=user?.id;activeRelease=null;view("release");
  $("#releaseTitle").textContent="Loading release…";$("#releaseMeta").textContent="";$("#releaseType").textContent="RELEASE";$("#releaseStatus").textContent="";$("#releaseCover").hidden=true;$("#releaseTracks").replaceChildren();
  $("#releasePlay").disabled=true;$("#releaseCopy").disabled=true;$("#releaseEdit").hidden=true;$("#releaseDelete").hidden=true;
  try{
    const item=await musicApi("/api/releases/"+encodeURIComponent(id));
    if(request!==releaseRequest||owner!==user?.id||$("#release").hidden)return;
    item.songs=hydrateMusicTracks(item.songs);activeRelease=item;
    $("#releaseTitle").textContent=item.title;$("#releaseType").textContent=item.type.toUpperCase();
    $("#releaseMeta").textContent=`${item.artistName} · ${item.releaseDate} · ${item.songs.length} tracks`;
    if(item.coverUrl){$("#releaseCover").src=item.coverUrl;$("#releaseCover").hidden=false;}
    $("#releasePlay").disabled=!item.songs.length;$("#releaseCopy").disabled=!item.songs.length;
    $("#releaseEdit").hidden=!item.own;$("#releaseDelete").hidden=!item.own;
    rows($("#releaseTracks"),item.songs);
    if(!item.songs.length)$("#releaseTracks").textContent="No available tracks.";
  }catch(error){if(request===releaseRequest)$("#releaseStatus").textContent=error.message;}
}
$("#releaseBack").onclick=()=>activeRelease?openCreator(activeRelease.creatorId):view("discover");
$("#releasePlay").onclick=()=>{if(activeRelease?.songs.length)play(activeRelease.songs[0],activeRelease.songs,"release:"+activeRelease.id);};
$("#releaseCopy").onclick=async()=>{if(!activeRelease)return;const url=new URL("/",location.origin);url.searchParams.set("release",activeRelease.id);try{await navigator.clipboard.writeText(url.href);$("#releaseStatus").textContent="Link copied.";}catch{prompt("Copy release link",url.href);}};
$("#releaseEdit").onclick=()=>{if(activeRelease?.own)openReleaseEditor(activeRelease);};
$("#releaseDelete").onclick=async()=>{if(!activeRelease?.own||!confirm("Delete this release? The individual songs stay in D50."))return;const item=activeRelease;try{await musicApi("/api/releases/"+item.id,"DELETE");openCreator(item.creatorId);}catch(error){$("#releaseStatus").textContent=error.message;}};
function renderReleaseChoices(){
  const container=$("#releaseSongChoices");container.replaceChildren();
  const order=[...releaseSelection,...releaseAvailable.map(song=>song.id).filter(id=>!releaseSelection.includes(id))];
  for(const id of order){
    const song=releaseAvailable.find(item=>item.id===id);if(!song)continue;
    const row=document.createElement("div");row.className="release-choice";
    const label=document.createElement("label"),check=document.createElement("input");check.type="checkbox";check.checked=releaseSelection.includes(id);
    check.onchange=()=>{if(check.checked)releaseSelection.push(id);else releaseSelection=releaseSelection.filter(value=>value!==id);renderReleaseChoices();};
    label.append(check,document.createTextNode(" "+song.title));row.append(label);
    if(check.checked)for(const delta of [-1,1]){
      const move=document.createElement("button");move.type="button";move.textContent=delta<0?"↑":"↓";move.setAttribute("aria-label",delta<0?"Move up":"Move down");
      const index=releaseSelection.indexOf(id);move.disabled=index+delta<0||index+delta>=releaseSelection.length;
      move.onclick=()=>{[releaseSelection[index],releaseSelection[index+delta]]=[releaseSelection[index+delta],releaseSelection[index]];renderReleaseChoices();};row.append(move);
    }
    container.append(row);
  }
  if(!order.length)container.textContent="Upload an approved song first.";
}
async function openReleaseEditor(item){
  if(!user||user.banned)return;
  const owner=user.id;
  editedRelease=item;view("releaseEditor");$("#releaseFormStatus").textContent="Loading tracks…";
  const form=$("#releaseForm");const submit=form.querySelector("button[type=submit]");submit.disabled=true;
  $("#releaseSongChoices").replaceChildren();$("#releaseEditorTitle").textContent=item?"Edit release":"Create a release";
  $("#releaseFormTitle").value=item?.title||"";$("#releaseFormType").value=item?.type||"single";
  const today=new Date().toISOString().slice(0,10);$("#releaseFormDate").max=today;$("#releaseFormDate").value=item?.releaseDate||today;
  try{
    const data=await musicApi("/api/creators/"+encodeURIComponent(owner));
    if(user?.id!==owner||$("#releaseEditor").hidden)return;
    releaseAvailable=data.songs;releaseSelection=(item?.songs||[]).map(song=>song.id).filter(id=>releaseAvailable.some(song=>song.id===id));
    renderReleaseChoices();$("#releaseFormStatus").textContent="";submit.disabled=false;
  }catch(error){$("#releaseFormStatus").textContent=error.message;}
}
$("#releaseEditorBack").onclick=()=>{if(user)openCreator(user.id);else view("home");};
$("#releaseForm").onsubmit=async event=>{
  event.preventDefault();const button=event.currentTarget.querySelector("button[type=submit]");button.disabled=true;
  try{
    const data=await musicApi("/api/releases","POST",{id:editedRelease?.id,title:$("#releaseFormTitle").value,type:$("#releaseFormType").value,releaseDate:$("#releaseFormDate").value,trackIds:releaseSelection});
    await openRelease(data.id);
  }catch(error){$("#releaseFormStatus").textContent=error.message;}finally{button.disabled=false;}
};
let sharedSongRequest=0;
function openSharePanel(kind,id,title){
  const url=new URL("https://d50-music.com/");url.searchParams.set(kind,id);
  const endpoint="/api/share/qr/"+kind+"/"+encodeURIComponent(id);
  $("#shareTitle").textContent="Share "+title;$("#shareUrl").value=url.href;$("#shareStatus").textContent="";
  $("#shareQr").src=endpoint;$("#shareDownload").href=endpoint;$("#shareNative").hidden=typeof navigator.share!=="function";
  $("#sharePanel").hidden=false;
}
$("#shareClose").onclick=()=>{$("#sharePanel").hidden=true;};
$("#shareCopy").onclick=async()=>{const url=$("#shareUrl").value;try{await navigator.clipboard.writeText(url);$("#shareStatus").textContent="Link copied.";}catch{prompt("Copy link",url);}};
$("#shareNative").onclick=async()=>{try{await navigator.share({title:$("#shareTitle").textContent,url:$("#shareUrl").value});}catch(error){if(error.name!=="AbortError")$("#shareStatus").textContent="Sharing unavailable. Copy the link instead.";}};
$("#shareQr").onerror=()=>{$("#shareStatus").textContent="QR unavailable. You can still copy the link.";};
async function openSharedSong(id){
  const request=++sharedSongRequest,owner=user?.id;view("sharedSong");$("#sharedSongTitle").textContent="Loading song…";$("#sharedSongArtist").textContent="";$("#sharedSongCover").hidden=true;$("#sharedSongTrack").replaceChildren();$("#sharedSongStatus").textContent="";
  try{
    const item=await musicApi("/api/share/song/"+encodeURIComponent(id));
    if(request!==sharedSongRequest||owner!==user?.id||$("#sharedSong").hidden)return;
    const song=hydrateMusicTracks([item])[0];$("#sharedSongTitle").textContent=song.title;setCreatorByline($("#sharedSongArtist"),song);
    if(song.coverUrl){$("#sharedSongCover").src=song.coverUrl;$("#sharedSongCover").hidden=false;}
    rows($("#sharedSongTrack"),[song]);
  }catch(error){if(request===sharedSongRequest)$("#sharedSongStatus").textContent=error.message;}
}
let openSongActionMenu=null;
function closeSongActionMenu(restoreFocus=false) {
  if(!openSongActionMenu)return;
  const {anchor,panel}=openSongActionMenu;
  openSongActionMenu=null;
  panel.remove();
  anchor.setAttribute("aria-expanded","false");
  anchor.removeAttribute("aria-controls");
  if(restoreFocus&&anchor.isConnected)anchor.focus({preventScroll:true});
}
function positionSongActionMenu(){
  if(!openSongActionMenu)return;
  const {anchor,panel}=openSongActionMenu;
  if(!anchor.isConnected){closeSongActionMenu();return;}
  const rect=anchor.getBoundingClientRect(),gap=8;
  if(rect.bottom<0||rect.top>window.innerHeight||rect.right<0||rect.left>innerWidth){closeSongActionMenu();return;}
  const width=panel.offsetWidth,height=panel.offsetHeight;
  panel.style.left=Math.max(gap,Math.min(rect.left,innerWidth-width-gap))+"px";
  panel.style.top=Math.max(gap,Math.min(rect.bottom+gap+height<=innerHeight?rect.bottom+gap:rect.top-height-gap,innerHeight-height-gap))+"px";
}
document.addEventListener("pointerdown",event=>{
  if(openSongActionMenu&&!openSongActionMenu.panel.contains(event.target)&&!openSongActionMenu.anchor.contains(event.target))closeSongActionMenu();
},true);
document.addEventListener("keydown",event=>{
  if(event.key==="Escape"&&openSongActionMenu){event.preventDefault();closeSongActionMenu(true);}
});
window.addEventListener("resize",positionSongActionMenu);
document.addEventListener("scroll",event=>{
  if(openSongActionMenu&&!openSongActionMenu.panel.contains(event.target))closeSongActionMenu();
},true);
function createSongActions(song, deleteButton=null, categoryPicker=null) {
  const wrapper=document.createElement("div");wrapper.className="song-actions";
  const anchor=document.createElement("button");anchor.type="button";anchor.className="song-actions-trigger";anchor.textContent="⋯";
  anchor.setAttribute("aria-label","More actions for "+song.title);anchor.setAttribute("aria-expanded","false");
  anchor.onclick=event=>{
    event.stopPropagation();
    if(openSongActionMenu?.anchor===anchor){closeSongActionMenu(true);return;}
    closeSongActionMenu();
    const panel=document.createElement("div");panel.id="songActionPopover";panel.className="song-actions-panel";panel.setAttribute("role","group");panel.setAttribute("aria-label","Actions for "+song.title);
    const title=document.createElement("strong");title.className="song-action-title";title.textContent=song.title;panel.append(title);
    if (matchMedia("(max-width: 767px)").matches) {
      panel.append(createQueueInjector(song));
      if (categoryPicker && !categoryPicker.hidden) {
        const picker = categoryPicker.cloneNode(true);
        picker.value = categoryPicker.value;
        picker.onchange = () => assignSongCategory(song, picker.value, picker);
        panel.append(picker);
      }
    }
    appendSongShare(panel,song);
    const similar=document.createElement("button");similar.type="button";similar.textContent="Find similar songs";similar.onclick=()=>openSimilarSongs(song);panel.append(similar);
    if(deleteButton&&!deleteButton.hidden){deleteButton.textContent="Delete song";panel.append(deleteButton);}
    panel.addEventListener("click",event=>{event.stopPropagation();if(event.target.closest("button"))closeSongActionMenu(true);});
    document.body.append(panel);openSongActionMenu={anchor,panel};
    anchor.setAttribute("aria-expanded","true");anchor.setAttribute("aria-controls","songActionPopover");positionSongActionMenu();
    panel.querySelector("button")?.focus({preventScroll:true});
  };
  wrapper.onclick=event=>event.stopPropagation();
  wrapper.append(anchor);return wrapper;
}
function createDirectSongControls(song,categoryPicker=null,deleteButton=null){
  const controls=document.createElement("div");controls.className="direct-song-controls";
  controls.append(createQueueInjector(song));
  const secondary=document.createElement("div");secondary.className="direct-song-secondary";
  secondary.append(createSongActions(song,deleteButton,categoryPicker));
  if(categoryPicker&&!categoryPicker.hidden){
    categoryPicker.setAttribute("aria-label","Assign category for "+song.title);
    categoryPicker.title="Assign category";
    categoryPicker.options[0].textContent="Assign category";
    categoryPicker.addEventListener("click",event=>event.stopPropagation());
    secondary.append(categoryPicker);
  }
  controls.append(secondary);
  controls.addEventListener("click",event=>event.stopPropagation());
  return controls;
}
function appendSongShare(element,song){
  const button=document.createElement("button");button.type="button";button.className="song-share";button.textContent="Share";button.setAttribute("aria-label","Share "+song.title);
  button.onclick=event=>{event.stopPropagation();openSharePanel("song",song.id,song.title);};element.append(button);
}
let initialSong=new URLSearchParams(location.search).get("song");
let initialRelease=new URLSearchParams(location.search).get("release");
let initialArtist = new URLSearchParams(location.search).get("artist");
function openInitialArtist() {
  if(initialSong){const id=initialSong;initialSong=null;openSharedSong(id);return;}
  if (initialRelease) {const id=initialRelease;initialRelease=null;openRelease(id);return;}
  if (!initialArtist) return;
  const id = initialArtist;
  initialArtist = null;
  openCreator(id);
}
function rows(el, list) {
  closeSongActionMenu();
  el.innerHTML = "";
  list.forEach((s) => {
    let r = document.createElement("div");
    r.className = "row";
    r.dataset.songId = s.id;
    r.dataset.reportId = s.id;
    r.dataset.reportName = s.title;
    r.dataset.reportType = "song";
    r.innerHTML =
      '<button class="inline-play" aria-label="Play">▶</button><i>◎</i><span><b></b><small>Stored on this PC</small></span><em>Local upload</em><select class="category-select"><option value="">No category</option></select><button class="heart">♡</button><button class="del">Delete</button>';
    appendAdminBoostHearts(r, s);
    r.querySelector("b").textContent = s.title;
    setCreatorByline(r.querySelector("small"), s);
    r.classList.add("compact-song-row");
    r.querySelector("em").remove();
    if (el.id === "creatorSongs" && user?.id === (s.ownerId || s.uploadedBy) && !user.banned) {
      const disclosure = document.createElement("button");
      disclosure.type = "button";
      disclosure.className = "creator-link";
      disclosure.textContent = s.aiGenerated ? "Edit AI info" : "Declare AI info";
      disclosure.onclick = async () => {
        if (!confirm("Confirm this track was created with AI assistance and you have permission to share its music, vocals and cover art on D50.")) return;
        const aiTool = prompt("AI tool (optional)", s.aiTool || "");
        if (aiTool === null) return;
        disclosure.disabled = true;
        try {
          const response = await apiFetch("/api/songs/" + encodeURIComponent(s.id) + "/ai-disclosure", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ aiGenerated: true, rightsConfirmed: true, aiTool })
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || "Update failed.");
          await load();
          await openCreator(user.id);
        } catch (error) { alert(error.message); }
        finally { disclosure.disabled = false; }
      };
      r.querySelector("span").append(disclosure);
    }
    const artwork = r.querySelector("i");
    if (s.coverUrl) {
      artwork.classList.add("row-cover-art");
      artwork.textContent = "";
      artwork.style.backgroundImage = `url("${s.coverUrl}")`;
    }
    r.querySelector(".inline-play").onclick = () => toggleSong(s, list, el.id);
    r.addEventListener("click", event => {
      if (matchMedia("(max-width: 767px)").matches && !event.target.closest("button, select, a, .direct-song-controls")) toggleSong(s, list, el.id);
    });
    let h = r.querySelector(".heart");
    h.disabled = !canLikeSongs();
    h.title = likeTitle(s);
    h.textContent = s.liked ? "♥" : "♡";
    h.classList.toggle("liked", !!s.liked);
    h.onclick = () => like(s);
    const select = r.querySelector(".category-select");
    const availableCategories = manageableCategories();
    select.hidden = !user?.canManage || !availableCategories.length;
    availableCategories.forEach((category) => {
      const option = document.createElement("option");
      option.value = category.id;
      option.textContent = category.name;
      option.selected = (s.categoryIds || []).includes(category.id);
      select.append(option);
    });
    select.onchange = () => assignSongCategory(s, select.value, select);
    const deleteButton = r.querySelector(".del");
    deleteButton.hidden = !canDeleteSong(s);
    deleteButton.textContent = "🗑";
    deleteButton.title = `Delete ${s.title}`;
    deleteButton.onclick = () => deleteSong(s);
    appendManagerAccountShortcut(r, s, "row-account-shortcut");
    select.remove();deleteButton.remove();
    const controls=createDirectSongControls(s,select,deleteButton);
    r.querySelector("span").append(controls);
    el.append(r);
  });
  updateActiveSong();
}

function updateHorizontalScrollButtons(scroller) {
  const shelf = scroller?.closest(".horizontal-scroll-controls");
  if (!shelf) return;
  const previous = shelf.querySelector(".horizontal-scroll-button.previous");
  const next = shelf.querySelector(".horizontal-scroll-button.next");
  if (!previous || !next) return;
  const maximum = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  const canScroll = maximum > 4;
  previous.hidden = !canScroll;
  next.hidden = !canScroll;
  previous.disabled = !canScroll || scroller.scrollLeft <= 3;
  next.disabled = !canScroll || scroller.scrollLeft >= maximum - 3;
}

function addHorizontalScrollButtons(scroller) {
  if (!scroller || scroller.dataset.scrollButtons === "true") return;
  const shelf = scroller.parentElement;
  if (!shelf) return;
  scroller.dataset.scrollButtons = "true";
  shelf.classList.add("horizontal-scroll-controls");

  const makeButton = (direction) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `horizontal-scroll-button ${direction}`;
    button.textContent = direction === "previous" ? "‹" : "›";
    button.setAttribute(
      "aria-label",
      direction === "previous" ? "Scroll left" : "Scroll right",
    );
    button.onclick = (event) => {
      event.stopPropagation();
      const distance = Math.max(220, Math.round(scroller.clientWidth * 0.82));
      scroller.scrollBy({
        left: direction === "previous" ? -distance : distance,
        behavior: "smooth",
      });
    };
    return button;
  };

  shelf.append(makeButton("previous"), makeButton("next"));
  scroller.addEventListener(
    "scroll",
    () => updateHorizontalScrollButtons(scroller),
    { passive: true },
  );
  requestAnimationFrame(() => updateHorizontalScrollButtons(scroller));
}

window.addEventListener("resize", () => {
  $$(".horizontal-scroll-controls > .horizontal-scroll-row").forEach(
    updateHorizontalScrollButtons,
  );
});

function renderLibrary() {
  const container = $("#songs");
  const count = $("#libraryCount");
  const categoryContainer = $("#libraryCategories");
  categoryContainer.innerHTML = "";
  if (!user) {
    count.textContent = "Sign in to save your favorite tracks.";
    container.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "library-empty";
    empty.innerHTML =
      "<b>Your saved music will appear here.</b><span>Log in with a Premium account to like songs and build your library.</span>";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Log in / Create account";
    button.onclick = () => showAccountGate();
    empty.append(button);
    container.append(empty);
    return;
  }
  const likedSongs = savedSongs.filter((song) => song.liked);
  const privateCategories = categories.filter(
    (category) => category.ownerId === user.id,
  );
  const savedCategories = categories.filter((category) => category.liked);
  const libraryCategories = [
    ...privateCategories,
    ...savedCategories.filter(
      (category) =>
        !privateCategories.some((owned) => owned.id === category.id),
    ),
  ];
  count.textContent = `${likedSongs.length} saved ${likedSongs.length === 1 ? "track" : "tracks"} · ${savedCategories.length}/10 saved categories`;
  if (!likedSongs.length) {
    container.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "library-empty";
    empty.innerHTML =
      "<b>Your library is ready.</b><span>Tap the heart on any song to save it here.</span>";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Browse songs";
    button.onclick = () => view("home");
    empty.append(button);
    container.append(empty);
  } else {
    rows(container, likedSongs);
  }
  if (!libraryCategories.length) return;
  const title = document.createElement("div");
  title.className = "library-category-heading";
  title.innerHTML =
    "<p class=\"eye\">YOUR COLLECTION</p><h2>Your categories</h2><span>Created categories and up to 10 saved favorites</span>";
  categoryContainer.append(title);
  libraryCategories.forEach((category) => {
    const categorySongs = songs.filter((song) =>
      (song.categoryIds || []).includes(category.id),
    );
    const shelf = document.createElement("section");
    shelf.className = "home-song-shelf library-category-shelf";
    shelf.dataset.categoryId = category.id;
    const heading = document.createElement("div");
    heading.className = "shelf-heading";
    const name = document.createElement("h2");
    name.textContent = category.name;
    const total = document.createElement("span");
    total.className = "library-category-count";
    const isOwned = category.ownerId === user.id;
    total.textContent = `${categorySongs.length}/50 tracks · ${isOwned ? "Created by you" : "♥ Saved category"}`;
    heading.append(name, total);
    if (category.liked) {
      const unlike = document.createElement("button");
      unlike.className = "library-category-unlike";
      unlike.type = "button";
      unlike.innerHTML = '<span aria-hidden="true">♥</span> Remove from Library';
      unlike.title = `Unlike ${category.name} and remove it from Your Library`;
      unlike.setAttribute("aria-label", unlike.title);
      unlike.onclick = () => likeCategory(category);
      heading.append(unlike);
    }
    const row = document.createElement("div");
    row.className =
      "cards horizontal-scroll-row category-track-container library-category-track-row";
    categorySongs.forEach((song) =>
      row.append(
        createHomeSongCard(song, categorySongs, `library:${category.id}`),
      ),
    );
    if (!categorySongs.length) {
      const empty = document.createElement("div");
      empty.className = "home-filter-empty";
      empty.textContent = "No songs assigned to this category yet.";
      row.append(empty);
    }
    shelf.append(heading, row);
    categoryContainer.append(shelf);
    addHorizontalScrollButtons(row);
  });
}
function syncFreeUploadCapacityFromManagedUploads() {
  if (!user || user.canManage) return;
  const owned = managedUploads.filter(
    (song) => song.ownerId === user.id || song.uploadedBy === user.id,
  );
  user.freeApprovedUploadCount = owned.filter(
    (song) => !song.status || song.status === "approved",
  ).length;
  user.freePendingUploadCount = owned.filter(
    (song) => song.status === "pending" || song.status === "pending_review",
  ).length;
}
function renderFreeUploadCapacity() {
  const form = $("#form");
  const notice = $("#freeUploadCapacity");
  if (!form || !notice) return;
  const isCapacityLimited = Boolean(user && !user.canManage && !user.banned);
  if (!isCapacityLimited) {
    notice.hidden = true;
    form.dataset.capacityLocked = "false";
    form.classList.remove("upload-capacity-locked");
    form.querySelectorAll("input, button").forEach(
      (control) => (control.disabled = false),
    );
    return;
  }
  const approved = Number(user.freeApprovedUploadCount || 0);
  const approvedLimit = Number(user.freeApprovedUploadLimit || 100);
  const approvedFull = approved >= approvedLimit;
  const locked = approvedFull;
  notice.hidden = false;
  notice.classList.toggle("capacity-locked", locked);
  notice.textContent = approvedFull
    ? "Your live approved catalog is full (Max 100). Delete an approved song to unlock a new upload slot."
    : `Public songs: ${approved}/${approvedLimit}`;
  form.dataset.capacityLocked = String(locked);
  form.classList.toggle("upload-capacity-locked", locked);
  form.querySelectorAll("input, button").forEach(
    (control) => (control.disabled = locked),
  );
}
function render() {
  closeSongActionMenu();
  renderLibrary();
  renderCategoryRankings();
  renderHomeSongRows();
  $("#count").textContent = managedUploads.length;
  renderUploadCategories();
  renderUploadedSongsManager();
  renderFreeUploadCapacity();
  renderMyCategoriesManager();
  renderCategories();
  renderCreatorStats();
  renderManagerAccountFilter();
  if (nextUpIds.some((id) => id && !queueSongById(id)))
    fillNextUp(nextUpIds);
  else renderNextUp();
  updateActiveSong();
}
function creatorTotals(songList = managedUploads, categoryList = categories) {
  if (!user) return { songLikes: 0, categoryLikes: 0 };
  return {
    songLikes: songList
      .filter((song) => (song.ownerId || song.uploadedBy) === user.id && (!song.status || song.status === "approved"))
      .reduce((total, song) => total + Number(song.likedCount || 0), 0),
    categoryLikes: categoryList
      .filter((category) => category.ownerId === user.id)
      .reduce((total, category) => total + Number(category.likedCount || 0), 0),
  };
}
function renderCreatorStats(songList = managedUploads, categoryList = categories) {
  const totals = creatorTotals(songList, categoryList);
  $("#creatorSongLikes").textContent = totals.songLikes.toLocaleString();
  $("#creatorCategoryLikes").textContent =
    totals.categoryLikes.toLocaleString();
  $(".creator-stats").classList.toggle("guest-stats", !user);
}
let creatorStatsBusy=false;
async function syncCreatorStats() {
  if (!user || document.hidden || creatorStatsBusy) return;
  creatorStatsBusy=true;
  const owner=user.id, generation=catalogGeneration;
  try {
    const [songsResponse, categoriesResponse, profileResponse] = await Promise.all([
      apiFetch(`/api/songs?page=1&limit=${SONG_PAGE_SIZE}`),
      apiFetch("/api/categories"),
      apiFetch("/api/auth/me"),
    ]);
    if (!songsResponse.ok || !categoriesResponse.ok) return;
    const [latestSongs, latestCategories] = await Promise.all([
      songsResponse.json(),
      categoriesResponse.json(),
    ]);
    if(user?.id!==owner || generation!==catalogGeneration) return;
    if (profileResponse.ok) {
      const latestProfile = await profileResponse.json();
      if(user?.id!==owner || generation!==catalogGeneration) return;
      const permissionsChanged =
        user.canManage !== latestProfile.canManage ||
        user.banned !== latestProfile.banned;
      const partnerChanged =
        user.isAffiliate !== latestProfile.isAffiliate ||
        user.affiliateCode !== latestProfile.affiliateCode ||
        user.referralCount !== latestProfile.referralCount ||
        user.affiliateApplication?.status !== latestProfile.affiliateApplication?.status;
      const newlyApproved = !user.isAffiliate && latestProfile.isAffiliate;
      Object.assign(user, latestProfile);
      renderBoostMilestones();
      renderFreeUploadCapacity();
      if (permissionsChanged || partnerChanged) updateProfile();
      if (partnerChanged && !$("#affiliatePartnerModal").hidden)
        renderPartnerDetails();
      if (newlyApproved && !document.querySelector(".modal:not([hidden])"))
        showPartnerDetails();
    }
    let requiresRender = false;
    latestSongs.forEach((latest) => {
      const existing = songs.find((song) => song.id === latest.id);
      if (existing) {
        const likeIsPending = pendingLikeUpdates.has(
          likeUpdateKey("song", existing.id),
        );
        const likeChanged =
          !likeIsPending &&
          (existing.liked !== latest.liked ||
            existing.likedCount !== latest.likedCount);
        if (
          existing.hasGold !== latest.hasGold ||
          existing.hasSilver !== latest.hasSilver
        ) requiresRender = true;
        Object.assign(existing, {
          ...(!likeIsPending
            ? {
                liked: latest.liked,
                likedCount: latest.likedCount,
                selfLikeExcluded: latest.selfLikeExcluded,
              }
            : {}),
          hasGold: latest.hasGold,
          hasSilver: latest.hasSilver,
          goldBoosted: latest.goldBoosted,
          silverBoosted: latest.silverBoosted,
        });
        if (likeChanged) {
          updateSongLikeElements(existing);
          syncSavedSong(existing);
        }
      }
    });
    latestCategories.forEach((latest) => {
      const existing = categories.find((category) => category.id === latest.id);
      if (existing) {
        const likeIsPending = pendingLikeUpdates.has(
          likeUpdateKey("category", existing.id),
        );
        const likeChanged =
          !likeIsPending &&
          (existing.liked !== latest.liked ||
            existing.likedCount !== latest.likedCount);
        if (
          existing.name !== latest.name ||
          existing.hasGold !== latest.hasGold ||
          existing.hasSilver !== latest.hasSilver
        ) requiresRender = true;
        Object.assign(existing, {
          ...(!likeIsPending
            ? {
                liked: latest.liked,
                likedCount: latest.likedCount,
                selfLikeExcluded: latest.selfLikeExcluded,
              }
            : {}),
          hasGold: latest.hasGold,
          hasSilver: latest.hasSilver,
          goldBoosted: latest.goldBoosted,
          silverBoosted: latest.silverBoosted,
          name: latest.name,
        });
        if (likeChanged) updateCategoryLikeElements(existing);
      }
    });
    const currentUploads = new Map(managedUploads.map(song=>[song.id,song]));
    for(const latest of latestSongs) { const entry=currentUploads.get(latest.id); if(entry && !pendingLikeUpdates.has(likeUpdateKey("song",entry.id))) entry.likedCount=latest.likedCount; }
    renderCreatorStats(managedUploads, latestCategories);
    if (requiresRender) render();
  } catch {
    // Keep the last known totals visible while the local server reconnects.
  } finally { creatorStatsBusy=false; }
}
setInterval(syncCreatorStats, 15000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) syncCreatorStats();
});
function openManagerSection(sectionId) {
  if (!user) return showAuth(true);
  view("upload");
  requestAnimationFrame(() => {
    const target = $(`#${sectionId}`);
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    target.focus({ preventScroll: true });
    target.classList.remove("manager-focus");
    requestAnimationFrame(() => target.classList.add("manager-focus"));
  });
}
function renderManagerAccountFilter() {
  const banner = $("#managerAccountFilter");
  if (!banner) return;
  const active = user?.adminMode === "master" && managerAccountFilter;
  banner.hidden = !active;
  $("#managerAccountFilterEmail").textContent = active
    ? managerAccountFilter.email || "Unknown account"
    : "";
  const banned = Boolean(active && managerAccountFilter.banned);
  const checking = Boolean(active && managerAccountFilter.checkingBanStatus);
  const status = $("#managerAccountBanStatus");
  status.hidden = !banned;
  status.textContent = banned
    ? `🔴 BANNED: ${managerAccountFilter.banReference || "Banned account"} - Reason: ${managerAccountFilter.banReason || "No reason recorded"}`
    : "";
  $("#banFilteredAccount").hidden = !active || banned || checking;
  $("#unbanFilteredAccount").hidden = !banned;
}
async function refreshManagerAccountBanStatus() {
  if (user?.adminMode !== "master" || !managerAccountFilter?.id) return;
  const targetId = managerAccountFilter.id;
  managerAccountFilter.checkingBanStatus = true;
  renderManagerAccountFilter();
  const response = await apiFetch("/api/admin/reports-bans", {
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!managerAccountFilter || managerAccountFilter.id !== targetId) return;
  managerAccountFilter.checkingBanStatus = false;
  if (response.ok) {
    const record = (data.bannedUsers || []).find(
      (account) => account.id === targetId,
    );
    managerAccountFilter.banned = Boolean(record);
    managerAccountFilter.banReference = record?.banReference || null;
    managerAccountFilter.banReason = record?.banReason || null;
  }
  renderManagerAccountFilter();
}
async function openManagerForAccount(id, email) {
  if (user?.adminMode !== "master" || !id) return;
  $("#adminCatalogQuery").value="";
  managerAccountFilter = {
    id,
    email: email || "Unknown account",
    checkingBanStatus: true,
  };
  hideModals();
  view("upload");
  renderUploadedSongsManager();
  renderMyCategoriesManager();
  renderManagerAccountFilter();
  await refreshManagerAccountBanStatus();
  requestAnimationFrame(() => {
    $("#managerAccountFilter").scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  });
}
$("#clearManagerAccountFilter").onclick = () => {
  managerAccountFilter = null;
  $("#adminCatalogQuery").value="";
  loadAdminCatalog();
  renderUploadedSongsManager();
  renderMyCategoriesManager();
  renderManagerAccountFilter();
};
let adminUiPromise = null;
function purgeAdminUi() {
  const previewAudio = $("#pendingPreviewAudio");
  if (previewAudio) previewAudio.pause();
  ["adminHubModal", "freeUploadsModal", "banAccountModal"].forEach((id) =>
    document.getElementById(id)?.remove(),
  );
  pendingPreviewId = null;
  banAccountTarget = null;
}
function bindAdminUi() {
  const codeForm = $("#adminCodeForm");
  const premiumCodeForm = $("#premiumCodeForm");
  const manualBan = $("#manualBanButton");
  const recoveryButton = $("#recoveryReviewButton");
  const banForm = $("#banAccountForm");
  const previewAudio = $("#pendingPreviewAudio");
  if (!codeForm || !premiumCodeForm || !manualBan || !recoveryButton || !banForm || !previewAudio)
    return false;
  codeForm.onsubmit = handleAdminCodeSubmit;
  premiumCodeForm.onsubmit = handlePremiumCodeSubmit;
  manualBan.onclick = () => openBanAccountModal();
  recoveryButton.onclick = openRecoveryReview;
  banForm.onsubmit = handleBanAccountSubmit;
  previewAudio.addEventListener("ended", handlePendingPreviewEnded);
  $$("#adminHubModal .modal-close, #freeUploadsModal .modal-close, #banAccountModal .modal-close").forEach(
    (button) => (button.onclick = purgeAdminUi),
  );
  initializeMobileSwipeToClose(document);
  return true;
}
async function ensureAdminUi() {
  if (user?.adminMode !== "master") return false;
  if ($("#adminHubModal")) return true;
  if (adminUiPromise) return adminUiPromise;
  adminUiPromise = (async () => {
    const response = await apiFetch("/api/admin/ui", { cache: "no-store" });
    if (!response.ok) {
      await handleLocked(response);
      return false;
    }
    const fragment = await response.text();
    if (user?.adminMode !== "master") return false;
    document.body.insertAdjacentHTML("beforeend", fragment);
    return bindAdminUi();
  })();
  try {
    return await adminUiPromise;
  } finally {
    adminUiPromise = null;
  }
}
async function openBanAccountModal(target = null) {
  if (user?.adminMode !== "master") return;
  if (!(await ensureAdminUi())) return;
  banAccountTarget = target?.id ? target : null;
  $("#banAccountForm").reset();
  $("#banAccountMessage").textContent = "";
  const fixedTarget = Boolean(banAccountTarget);
  $("#banAccountEmailLabel").hidden = fixedTarget;
  $("#banAccountEmail").required = !fixedTarget;
  $("#banAccountEmail").value = fixedTarget ? banAccountTarget.email || "" : "";
  $("#banAccountTargetText").textContent = fixedTarget
    ? `Ban ${banAccountTarget.email || "this account"}. Their active session will be revoked immediately.`
    : "Enter an account email and record the moderation decision.";
  $("#banAccountModal").hidden = false;
  (fixedTarget ? $("#banAccountReference") : $("#banAccountEmail")).focus();
}
$("#banFilteredAccount").onclick = () =>
  managerAccountFilter && openBanAccountModal(managerAccountFilter);
$("#unbanFilteredAccount").onclick = async () => {
  if (!managerAccountFilter?.banned) return;
  if (!confirm(`Unban ${managerAccountFilter.email || "this account"}?`)) return;
  const button = $("#unbanFilteredAccount");
  button.disabled = true;
  try {
    const response = await apiFetch(
      `/api/admin/users/${managerAccountFilter.id}/unban`,
      { method: "POST" },
    );
    if (!response.ok) return handleLocked(response);
    managerAccountFilter.banned = false;
    managerAccountFilter.banReference = null;
    managerAccountFilter.banReason = null;
    renderManagerAccountFilter();
    await load();
  } finally {
    button.disabled = false;
  }
};
$("#songStatsLink").onclick = () => openManagerSection("uploadedSongsSection");
$("#categoryStatsLink").onclick = () =>
  openManagerSection("categoriesManagerSection");
async function deleteCategory(categoryId, categoryName) {
  if (
    !confirm(
      `Delete the category "${categoryName}"? Its songs will stay on this PC.`,
    )
  )
    return;
  const response = await apiFetch(`/api/categories/${categoryId}`, {
    method: "DELETE",
  });
  if (!response.ok) return handleLocked(response);
  if (homeCategoryFilter === categoryId) homeCategoryFilter = "all";
  if (activeCategory?.id === categoryId) activeCategory = null;
  await load();
}
function likeCategory(category) {
  if (!user) return showAccountGate();
  if (!canLikeSongs()) return showPremium(true);
  queueOptimisticLike(category, "category");
}
function manageableCategories() {
  if (!user?.canManage) return [];
  return user.adminMode === "master"
    ? categories
    : categories.filter((category) => category.ownerId === user.id);
}
function categoryTrackCount(categoryId) {
  return (user?.adminMode==="master"?adminCatalog:songs).filter((song) => (song.categoryIds || []).includes(categoryId))
    .length;
}
async function assignSongCategory(song, categoryId, select) {
  const previousCategoryIds = [...(song.categoryIds || [])];
  const ownedIds = new Set(
    manageableCategories().map((category) => category.id),
  );
  const retainedIds = previousCategoryIds.filter((id) => !ownedIds.has(id));
  const requestedIds = categoryId ? [categoryId] : [];
  const response = await apiFetch(`/api/songs/${song.id}/categories`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categoryIds: requestedIds }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    select.value = previousCategoryIds.find((id) => ownedIds.has(id)) || "";
    if (data.code === "CATEGORY_FULL")
      return alert("This category is full. It already contains 50 songs.");
    if (data.code === "CATEGORY_NOT_OWNED")
      return alert("You can only use categories that you created.");
    return alert(data.error || "The category could not be updated.");
  }
  const updated = await response.json();
  song.categoryIds = updated.categoryIds || [...retainedIds, ...requestedIds];
  for(const item of [...songs,...managedUploads,...adminCatalog,...savedSongs,...discoveryTracks.values()])if(item.id===song.id)item.categoryIds=song.categoryIds;
  render();
}
function shuffledCategoryIds(items) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[randomIndex]] = [
      shuffled[randomIndex],
      shuffled[index],
    ];
  }
  return shuffled.slice(0, 10).map((category) => category.id);
}
function appendAdminBoostHearts(card, item) {
  const awards = [
    {
      active: Boolean(item.hasGold || item.goldBoosted),
      tier: "gold",
      title: "Master Admin Gold Boost",
    },
    {
      active: Boolean(item.hasSilver || item.silverBoosted),
      tier: "silver",
      title: "Master Admin Silver Boost",
    },
  ].filter((award) => award.active);
  card.classList.toggle(
    "gold-featured",
    awards.some((award) => award.tier === "gold"),
  );
  card.classList.toggle(
    "silver-featured",
    awards.some((award) => award.tier === "silver"),
  );
  card.classList.toggle("has-admin-boost", awards.length > 0);
  if (!awards.length) return;
  const tray = document.createElement("span");
  tray.className = "admin-boost-heart-tray";
  awards.forEach((award) => {
    const heart = document.createElement("span");
    heart.className = `active-admin-boost ${award.tier}`;
    heart.textContent = "♥";
    heart.title = award.title;
    tray.append(heart);
  });
  card.append(tray);
}
function appendManagerAccountShortcut(card, item, extraClass = "") {
  const ownerId = item?.ownerId || item?.uploadedBy;
  if (user?.adminMode !== "master" || !ownerId) return;
  const shortcut = document.createElement("button");
  shortcut.type = "button";
  shortcut.className = `account-manager-shortcut ${extraClass}`.trim();
  shortcut.textContent = "A";
  shortcut.title = `View content owned by ${item.ownerEmail || "this account"}`;
  shortcut.setAttribute("aria-label", shortcut.title);
  shortcut.onclick = (event) => {
    event.stopPropagation();
    openManagerForAccount(ownerId, item.ownerEmail);
  };
  card.classList.add("has-account-shortcut");
  card.append(shortcut);
}
function createCategoryRankingCard(category) {
  const card = document.createElement("div");
  card.className = "category-ranking-card";
  card.dataset.categoryId = category.id;
  const isOpen = homeCategoryFilter === category.id;
  card.classList.toggle("is-open", isOpen);
  card.dataset.reportId = category.id;
  card.dataset.reportName = category.name;
  card.dataset.reportType = "category";
  if (category.coverUrl) {
    card.classList.add("has-category-cover");
    card.style.backgroundImage = `linear-gradient(180deg, transparent 25%, #080611ee 100%), url("${category.coverUrl}")`;
  }
  const open = document.createElement("button");
  open.className = "category-ranking-open";
  open.type = "button";
  open.setAttribute("aria-pressed", String(isOpen));
  open.innerHTML = "<i>◆</i><b></b><small></small>";
  open.querySelector("b").textContent = category.name;
  open.querySelector("small").textContent =
    `${category.likedCount || 0} ${category.likedCount === 1 ? "like" : "likes"}`;
  open.onclick = () => {
    homeCategoryFilter =
      homeCategoryFilter === category.id ? "all" : category.id;
    renderCategoryRankings();
    renderHomeSongRows();
    requestAnimationFrame(() =>
      $("#homeSongRows")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      }),
    );
  };
  if (isOpen) {
    const viewing = document.createElement("span");
    viewing.className = "category-viewing-badge";
    viewing.textContent = "Viewing";
    card.append(viewing);
  }
  const heart = document.createElement("button");
  heart.className = "category-card-like";
  heart.type = "button";
  heart.disabled = !canLikeSongs();
  heart.textContent = category.liked ? "♥" : "♡";
  heart.classList.toggle("liked", !!category.liked);
  heart.setAttribute(
    "aria-label",
    `${category.liked ? "Unlike" : "Like"} ${category.name}`,
  );
  heart.title = likeTitle(category, "category");
  heart.onclick = () => likeCategory(category);
  appendAdminBoostHearts(card, category);
  card.append(open, heart);
  appendManagerAccountShortcut(card, category);
  return card;
}
function boostRank(item) {
  if (item.hasGold || item.goldBoosted) return 2;
  if (item.hasSilver || item.silverBoosted) return 1;
  return 0;
}
function renderCategoryRankings(refreshDiscoveries = false) {
  const container = $("#categoryRankings");
  container.innerHTML = "";
  if (!categories.length) {
    categoryDiscoveryIds = [];
    return;
  }
  const ranked = [...categories].sort(
    (first, second) =>
      boostRank(second) - boostRank(first) ||
      (second.likedCount || 0) - (first.likedCount || 0) ||
      first.name.localeCompare(second.name),
  );
  const top = ranked.slice(0, 10);
  const topIds=new Set(top.map(category=>category.id));
  const discoveryPool = categories.filter(category=>!topIds.has(category.id));
  const expectedDiscoveryCount = Math.min(10, discoveryPool.length);
  const validDiscoveryIds = new Set(
    discoveryPool.map((category) => category.id),
  );
  if (
    refreshDiscoveries ||
    categoryDiscoveryIds.length !== expectedDiscoveryCount ||
    categoryDiscoveryIds.some((id) => !validDiscoveryIds.has(id))
  ) {
    categoryDiscoveryIds = shuffledCategoryIds(discoveryPool);
  }
  const discoveries = categoryDiscoveryIds
    .map((id) => discoveryPool.find((category) => category.id === id))
    .filter(Boolean);
  const addRow = (title, items, refreshable = false) => {
    if (!items.length) return;
    const shelf = document.createElement("section");
    shelf.className = "category-ranking-shelf";
    const headingBar = document.createElement("div");
    headingBar.className = "category-ranking-heading";
    const heading = document.createElement("h2");
    heading.textContent = title;
    headingBar.append(heading);
    if (refreshable) {
      const refresh = document.createElement("button");
      refresh.type = "button";
      refresh.className = "category-discovery-refresh";
      refresh.innerHTML = '<span aria-hidden="true">↻</span> Refresh';
      refresh.setAttribute("aria-label", "Refresh random category discoveries");
      refresh.title = "Mix 10 new category discoveries";
      refresh.onclick = () => renderCategoryRankings(true);
      headingBar.append(refresh);
    }
    const row = document.createElement("div");
    row.className = "category-ranking-row horizontal-scroll-row";
    items.forEach((category) =>
      row.append(createCategoryRankingCard(category)),
    );
    shelf.append(headingBar, row);
    container.append(shelf);
    addHorizontalScrollButtons(row);
  };
  addRow("Top categories", top);
  addRow("More categories to discover", discoveries, true);
}
function createHomeSongCard(song, rowSongs, scopeName) {
  const card = document.createElement("div");
  card.className = "card";
  card.dataset.songId = song.id;
  card.dataset.reportId = song.id;
  card.dataset.reportName = song.title;
  card.dataset.reportType = "song";
  card.innerHTML =
    '<i>◎</i><button class="card-play" aria-label="Play">▶</button><button class="card-delete" aria-label="Delete song" title="Delete song">🗑</button><b></b><small>Local upload · D50</small><div class="card-like-wrap"><button class="heart" aria-label="Like song">♡</button><span class="song-like-count">0</span></div><select class="category-select"><option value="">No category</option></select>';
  card.querySelector("b").textContent = song.title;
  setCreatorByline(card.querySelector("small"), song);
  appendAdminBoostHearts(card, song);
  const artwork = card.querySelector("i");
  if (song.coverUrl) {
    artwork.classList.add("custom-cover-art");
    artwork.textContent = "";
    const img=document.createElement("img");
    img.loading="lazy"; img.decoding="async"; img.alt=""; img.src=song.coverUrl; artwork.append(img);
  }
  const picker = card.querySelector("select");
  const deleteButton = card.querySelector(".card-delete");
  deleteButton.remove();
  const availableCategories = manageableCategories();
  picker.hidden = !user?.canManage || !availableCategories.length;
  availableCategories.forEach((category) => {
    const option = document.createElement("option");
    option.value = category.id;
    option.textContent = category.name;
    option.selected = (song.categoryIds || []).includes(category.id);
    picker.append(option);
  });
  picker.onclick = (event) => event.stopPropagation();
  picker.onchange = (event) => {
    event.stopPropagation();
    assignSongCategory(song, picker.value, picker);
  };
  const likeButton = card.querySelector(".heart");
  likeButton.textContent = song.liked ? "♥" : "♡";
  likeButton.classList.toggle("liked", !!song.liked);
  likeButton.disabled = !canLikeSongs();
  likeButton.title = likeTitle(song);
  likeButton.onclick = (event) => {
    event.stopPropagation();
    like(song);
  };
  card.querySelector(".song-like-count").textContent = song.likedCount || 0;
  card.onclick = () => toggleSong(song, rowSongs, scopeName);
  appendManagerAccountShortcut(card, song, "song-account-shortcut");
  picker.remove();
  const controls=createDirectSongControls(song,picker);
  card.append(controls);
  return card;
}
function renderHomeSongRows(appendRecent = false) {
  closeSongActionMenu();
  const container = $("#homeSongRows");
  const previous = new Map([...container.children].map(shelf => [shelf.dataset.shelfId, shelf]));
  const fragment = document.createDocumentFragment();
  const selectedCategory = categories.find(
    (category) => category.id === homeCategoryFilter,
  );
  if (homeCategoryFilter !== "all" && !selectedCategory)
    homeCategoryFilter = "all";
  const rowsToShow = selectedCategory
    ? [
        {
          id: `category:${selectedCategory.id}`,
          title: selectedCategory.name,
          categoryId: selectedCategory.id,
          songs: songs.filter((song) =>
            (song.categoryIds || []).includes(selectedCategory.id),
          ),
        },
      ]
    : [
        { id: "trending", title: "Trending AI Hits", songs: homeChart, caption:"Last 7 days · qualified streams and likes" },
        { id: "recent", title: "Recently uploaded", songs },
        { id: "hall", title: "Hall of Fame", songs:homeDiscovery.hall, caption:"Most public likes of all time" },
        { id: "rising", title: "Rising Artists", artists:homeDiscovery.rising, caption:"Creators making waves this week" },
        { id: "gems", title: "Hidden Gems", songs:homeDiscovery.gems, caption:"Older tracks with fewer than 10 recorded qualified streams in the last 90 days" },
        { id: "spotlights", title: "Genre Spotlights", genres:homeDiscovery.spotlights, caption:"Find your favorite sound" },
      ];
  rowsToShow.forEach((definition) => {
    const existing = previous.get(definition.id);
    const oldRow = existing?.querySelector(".dashboard-song-row");
    if (appendRecent && definition.id === "recent" && oldRow) {
      const known = new Set([...oldRow.children].map(card=>card.dataset.songId));
      oldRow.querySelector(".home-filter-empty")?.remove();
      for (const song of definition.songs) if (!known.has(String(song.id)))
        oldRow.append(createHomeSongCard(song, definition.songs, definition.id));
      const scrollLeft=oldRow.scrollLeft;
      fragment.append(existing);
      requestAnimationFrame(()=>{oldRow.dataset.lastScroll=String(scrollLeft); oldRow.scrollLeft=scrollLeft;updateHorizontalScrollButtons(oldRow);});
      return;
    }
    const shelf = document.createElement("section");
    shelf.className = "home-song-shelf";
    shelf.dataset.shelfId = definition.id;
    const heading = document.createElement("div");
    heading.className = "shelf-heading";
    const title = document.createElement("h2");
    title.textContent = definition.title;
    heading.append(title);
    if(definition.caption){const label=document.createElement("small");label.className="home-chart-caption";label.textContent=definition.caption;heading.append(label);}
    if (definition.id === "trending") {
      const chartButton=document.createElement("button");chartButton.type="button";chartButton.className="home-chart-link";chartButton.textContent="View chart →";
      chartButton.onclick=()=>{$("#query").value="";discoveryGenre="";discoveryRelated="";discoverFilter="all";chartScrollRequested=true;view("discover");};
      heading.append(chartButton);
    }
    if (definition.categoryId) {
      const close = document.createElement("button");
      close.className = "shelf-delete";
      close.type = "button";
      close.textContent = "×";
      close.title = "Close category row";
      close.setAttribute("aria-label", `Close ${definition.title}`);
      close.onclick = () => {
        homeCategoryFilter = "all";
        renderCategoryRankings();
        renderHomeSongRows();
      };
      heading.append(close);
    }
    const row = document.createElement("div");
    row.className = "horizontal-scroll-row dashboard-song-row "+(definition.artists?"home-artist-row":definition.genres?"home-genre-row":"cards "+(definition.categoryId?"category-track-container":definition.id==="recent"?"recently-uploaded-container":"trending-container"));
    if(definition.artists){
      for(const artist of definition.artists){
        const button=document.createElement("button");button.type="button";button.className="home-artist-card";
        const avatar=document.createElement(artist.imageUrl?"img":"span");avatar.className="home-artist-avatar";
        if(artist.imageUrl){avatar.src=artist.imageUrl;avatar.alt="";avatar.loading="lazy";}else avatar.textContent="♪";
        const name=document.createElement("b");name.textContent=artist.name+(artist.verified?" ✓":"");
        const stats=document.createElement("small");stats.textContent=artist.tracks+" tracks · "+artist.followers+" followers";
        button.append(avatar,name,stats);button.onclick=()=>openCreator(artist.id);row.append(button);
      }
    }else if(definition.genres){
      const colors=["#6337a0","#185c78","#28675e","#963b61","#605694"];
      for(const [index,genre] of definition.genres.entries()){
        const button=document.createElement("button");button.type="button";button.className="home-genre-card";
        button.style.setProperty("--genre-bg",colors[index%colors.length]);
        const name=document.createElement("b");name.textContent=genre.name==="untagged"?"Explore unclassified":genre.name;
        const stats=document.createElement("small");stats.textContent=genre.count+" tracks";
        button.append(name,stats);button.onclick=()=>{$("#query").value="";discoveryRelated="";discoverFilter="genres";discoveryGenre=genre.name;view("discover");};row.append(button);
      }
    }else for(const [index,song] of definition.songs.entries()){
      const card=createHomeSongCard(song,definition.songs,definition.id);
      if(definition.id==="trending"||definition.id==="hall"){
        const rank=document.createElement("span");rank.className="home-chart-rank";rank.textContent="#"+(index+1);
        rank.setAttribute("aria-label","Chart position "+(index+1));card.append(rank);
      }
      row.append(card);
    }
    if(!row.children.length){
      const empty=document.createElement("div");empty.className="home-filter-empty";
      empty.textContent=definition.categoryId?"No songs assigned to this category yet.":definition.id==="recent"?"No songs uploaded yet.":
        homeChartState==="loading"?"Loading music…":homeChartState==="error"?"Could not load this shelf. Open Discover or return Home to retry.":
        definition.id==="hall"?"The most liked songs will appear here.":definition.id==="gems"?(homeDiscovery.gemsAvailable?"No eligible hidden gems yet.":"Recorded listening statistics are unavailable."):
        definition.id==="rising"?"Artists will appear after publishing music.":definition.id==="spotlights"?"Genres will appear as creators tag their music.":"No chart tracks yet.";
      row.append(empty);
    }
    shelf.append(heading, row);
    fragment.append(shelf);
    addHorizontalScrollButtons(row);
    if (definition.id === "recent" || definition.categoryId) row.addEventListener("scroll",()=>{
      if(row.scrollLeft > Number(row.dataset.lastScroll||0) && row.scrollWidth-row.clientWidth-row.scrollLeft < 240) loadNextSongPage();
      row.dataset.lastScroll=String(row.scrollLeft);
    },{passive:true});
    if (oldRow) { const scrollLeft=oldRow.scrollLeft; requestAnimationFrame(()=>{row.dataset.lastScroll=String(scrollLeft); row.scrollLeft=scrollLeft;updateHorizontalScrollButtons(row);}); }
  });
  container.replaceChildren(fragment);
}
function renderUploadCategories() {
  const container = $("#uploadCategoryChoices");
  container.innerHTML = "";
  const availableCategories = manageableCategories();
  if (!availableCategories.length) {
    const note = document.createElement("small");
    note.className = "category-empty-note";
    note.textContent = "Create a category in the sidebar first!";
    container.append(note);
    return;
  }
  availableCategories.forEach((category) => {
    const label = document.createElement("label");
    label.className = "category-checkbox";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = "categoryIds";
    checkbox.value = category.id;
    checkbox.onchange = () => {
      if (checkbox.checked && categoryTrackCount(category.id) >= 50) {
        checkbox.checked = false;
        alert("This category is full. It already contains 50 songs.");
        return;
      }
      if (checkbox.checked) managerCategoryPriority = category.id;
      else if (managerCategoryPriority === category.id) {
        const remaining = [
          ...container.querySelectorAll('input[name="categoryIds"]:checked'),
        ];
        managerCategoryPriority = remaining.at(-1)?.value || null;
      }
      renderUploadedSongsManager();
      requestAnimationFrame(() =>
        $("#uploadedSongsSection").scrollIntoView({
          behavior: "smooth",
          block: "start",
        }),
      );
    };
    const text = document.createElement("span");
    text.textContent = category.name;
    label.append(checkbox, text);
    container.append(label);
  });
}
async function updateManagedSongCategories(
  song,
  checkedCategoryIds,
  changedBox,
) {
  const response = await apiFetch(`/api/songs/${song.id}/categories`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categoryIds: checkedCategoryIds }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (changedBox) changedBox.checked = !changedBox.checked;
    if (data.code === "CATEGORY_FULL")
      return alert("This category is full. It already contains 50 songs.");
    return alert(data.error || "The categories could not be updated.");
  }
  const updated = await response.json();
  song.categoryIds = updated.categoryIds || [];
  for(const item of [...songs,...managedUploads,...adminCatalog,...savedSongs,...discoveryTracks.values()])if(item.id===song.id)item.categoryIds=song.categoryIds;
  render();
}
async function changeManagedSongCover(song, fileInput) {
  const file = fileInput.files[0];
  if (!file) return;
  if (!/\.(?:jpe?g|png)$/i.test(file.name)) {
    fileInput.value = "";
    return alert("Choose a JPG or PNG cover image.");
  }
  if (file.size > 2 * 1024 * 1024) {
    fileInput.value = "";
    return alert("The cover image must be 2 MB or smaller.");
  }
  const data = new FormData();
  data.append("cover", file);
  const response = await apiFetch(`/api/songs/${song.id}/cover`, {
    method: "PATCH",
    body: data,
  });
  const result = await response.json().catch(() => ({}));
  fileInput.value = "";
  if (!response.ok)
    return alert(result.error || "The cover could not be changed.");
  for(const item of [...songs,...managedUploads,...adminCatalog,...savedSongs,...discoveryTracks.values()])if(item.id===song.id)Object.assign(item,result);
  Object.assign(song,result);
  render();
}
function canDeleteSong(song) {
  return Boolean(
    user?.adminMode === "master" ||
    song.ownerId === user?.id ||
    song.uploadedBy === user?.id,
  );
}
async function deleteSong(song) {
  if (!canDeleteSong(song)) return;
  const isModeratingAnotherUser =
    user.adminMode === "master" &&
    (song.ownerId || song.uploadedBy) !== user.id;
  let reason = "";
  if (isModeratingAnotherUser) {
    reason = prompt("Reason for removal / Warning message for this user?", "");
    if (reason === null) return;
    reason = cleanText(reason, 500);
    if (!reason) return alert("A warning reason is required.");
  } else if (
    !confirm(`Permanently delete “${song.title}” and its audio file?`)
  ) {
    return;
  }
  const response = await apiFetch(`/api/songs/${song.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!response.ok) return handleLocked(response);
  if (currentId === song.id) {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    currentId = null;
    resetPlayerVisibility();
    queue = [];
    nextUpIds = [];
  }
  manualQueueSlots=manualQueueSlots.map(id=>id===song.id?null:id);
  nextUpIds=nextUpIds.map(id=>id===song.id?null:id);
  if(!currentId)nextUpIds=manualQueueSlots.slice();
  creatorPlayback.delete(song.id);
  discoveryTracks.delete(song.id);
  musicTrackCache.delete(song.id);
  creatorTracks = creatorTracks.filter(item => item.id !== song.id);
  await load();
  if (!$("#creator").hidden && creatorId) await openCreator(creatorId);
  if (!$("#discover").hidden) await loadDiscovery();
  if (!$("#release").hidden && activeRelease) await openRelease(activeRelease.id);
}
const deleteManagedSong = deleteSong;
let adminCatalog=[],adminCatalogPage=0,adminCatalogTotal=0,adminCatalogHasMore=false,adminCatalogRequest=0,adminCatalogTimer;
async function loadAdminCatalog(append=false) {
  if(user?.adminMode!=="master")return;
  const request=++adminCatalogRequest,owner=user.id,filter=managerAccountFilter?.id||"",query=$("#adminCatalogQuery").value.trim();
  const page=append?adminCatalogPage+1:1;
  if(!append){adminCatalog=[];adminCatalogTotal=0;adminCatalogHasMore=false;renderUploadedSongsManager();}
  $("#adminCatalogStatus").textContent="Loading catalog…";$("#adminCatalogMore").disabled=true;
  try{
    const response=await apiFetch("/api/admin/catalog?"+new URLSearchParams({page,owner:filter,q:query}),{cache:"no-store"});
    const result=await response.json();
    if(request!==adminCatalogRequest||user?.id!==owner||user?.adminMode!=="master")return;
    if(!response.ok)throw Error(result.error||"Catalog unavailable.");
    const known=new Set(adminCatalog.map(song=>song.id));
    adminCatalog.push(...result.songs.filter(song=>!known.has(song.id)));
    adminCatalogPage=page;adminCatalogTotal=result.total;adminCatalogHasMore=result.hasMore;
    renderUploadedSongsManager();$("#adminCatalogStatus").textContent="";
  }catch(error){if(request===adminCatalogRequest&&user?.id===owner&&user?.adminMode==="master")$("#adminCatalogStatus").textContent=error.message;}
  finally{if(request===adminCatalogRequest)$("#adminCatalogMore").disabled=false;}
}
$("#adminCatalogQuery").oninput=()=>{clearTimeout(adminCatalogTimer);adminCatalogRequest++;adminCatalogTimer=setTimeout(()=>loadAdminCatalog(),250);};
$("#adminCatalogRefresh").onclick=()=>loadAdminCatalog();
$("#adminCatalogMore").onclick=()=>loadAdminCatalog(true);
function renderUploadedSongsManager() {
  const container = $("#uploadedSongsManager");
  if (!container) return;
  const master=user?.adminMode==="master";
  $("#adminCatalogControls").hidden=!master;
  $("#adminCatalogMore").hidden=!master||!adminCatalogHasMore;
  $("#managerEyebrow").textContent=master?"MASTER SONG MANAGER":"CREATOR STUDIO";
  $("#uploadedSongsTitle").textContent=master?"Published songs":"Your Uploaded Songs";
  container.innerHTML = "";
  let uploadedSongs = user ? master ? adminCatalog : managedUploads : [];
  uploadedSongs = [...uploadedSongs].sort((first, second) => {
    if (!managerCategoryPriority) return 0;
    const firstMatches = (first.categoryIds || []).includes(
      managerCategoryPriority,
    );
    const secondMatches = (second.categoryIds || []).includes(
      managerCategoryPriority,
    );
    return Number(secondMatches) - Number(firstMatches);
  });
  const priorityCategory = categories.find(
    (category) => category.id === managerCategoryPriority,
  );
  $("#uploadedSongsCount").textContent = master ? `${uploadedSongs.length} of ${adminCatalogTotal} songs` : `${uploadedSongs.length} ${
    uploadedSongs.length === 1 ? "song" : "songs"
  }${priorityCategory ? ` · ${priorityCategory.name} first` : ""}`;
  if (!uploadedSongs.length) {
    const empty = document.createElement("div");
    empty.className = "manager-empty";
    empty.textContent = master ? "No matching published songs." : "You have not uploaded any songs yet.";
    container.append(empty);
    return;
  }
  const availableCategories = manageableCategories();
  uploadedSongs.forEach((song) => {
    const row = document.createElement("article");
    row.className = "uploaded-song-manager-row";
    row.dataset.songId = song.id;
    row.dataset.reportId = song.id;
    row.dataset.reportName = song.title;
    row.dataset.reportType = "song";
    appendAdminBoostHearts(row, song);

    const cover = document.createElement("div");
    cover.className = "manager-cover";
    cover.textContent = "◎";
    if (song.coverUrl) {
      cover.textContent = "";
      cover.style.backgroundImage = `url("${song.coverUrl}")`;
    }
    const playButton = document.createElement("button");
    playButton.type = "button";
    playButton.className = "inline-play manager-cover-play";
    playButton.textContent =
      currentId === song.id && !audio.paused ? "⏸" : "▶";
    playButton.title = `Play ${song.title}`;
    playButton.setAttribute("aria-label", playButton.title);
    playButton.onclick = () =>
      toggleSong(song, uploadedSongs, "uploaded-song-manager");
    cover.append(playButton);

    const details = document.createElement("div");
    details.className = "manager-song-details";
    const title = document.createElement("b");
    title.textContent = song.title;
    const subtitle = document.createElement("small");
    subtitle.textContent = `${song.uploaderName || song.ownerEmail || user.email} · ${["pending", "pending_review"].includes(song.status) ? "Pending Master Admin review" : "Approved"}`;
    const likeTotal = document.createElement("span");
    likeTotal.className = "manager-like-total";
    likeTotal.textContent = `♥ ${Number(song.likedCount || 0)} public ${Number(song.likedCount || 0) === 1 ? "like" : "likes"}`;
    details.append(title, subtitle, likeTotal);
    if(master&&song.possibleDuplicateTitle){const note=document.createElement("small");note.className="duplicate-title-note";note.textContent="Similar title on this artist account · review versions";details.append(note);}
    if(user && (user.id===(song.ownerId||song.uploadedBy)||user.adminMode==="master")){
      const genreLabel=document.createElement("label");genreLabel.className="manager-genre";genreLabel.textContent="Genre";
      const select=document.createElement("select");genreSelect(select,song.genre);
      select.onchange=async()=>{
        select.disabled=true;
        try{
          const res=await apiFetch("/api/songs/"+encodeURIComponent(song.id)+"/genre",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({genre:select.value})});
          const result=await res.json();if(!res.ok)throw Error(result.error||"Genre could not be saved.");
          for(const entry of [...songs,...managedUploads,...savedSongs,...discoveryTracks.values()])if(entry.id===song.id)entry.genre=result.genre;
          song.genre=result.genre;
        }catch(error){select.value=song.genre||"";alert(error.message);}
        finally{select.disabled=false;}
      };
      genreLabel.append(select);details.append(genreLabel);
    }

    const categoryArea = document.createElement("div");
    categoryArea.className = "manager-category-area";
    categoryArea.hidden = !user?.canManage;
    const categoryTitle = document.createElement("small");
    categoryTitle.textContent = "Categories";
    const checklist = document.createElement("div");
    checklist.className = "manager-category-checklist";
    if (!availableCategories.length) {
      const note = document.createElement("span");
      note.textContent = "No categories created";
      checklist.append(note);
    }
    availableCategories.forEach((category) => {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = category.id;
      checkbox.checked = (song.categoryIds || []).includes(category.id);
      checkbox.onchange = () => {
        if (
          checkbox.checked &&
          !(song.categoryIds || []).includes(category.id) &&
          categoryTrackCount(category.id) >= 50
        ) {
          checkbox.checked = false;
          return alert("This category is full. It already contains 50 songs.");
        }
        const checkedIds = [...checklist.querySelectorAll("input:checked")].map(
          (input) => input.value,
        );
        updateManagedSongCategories(song, checkedIds, checkbox);
      };
      const name = document.createElement("span");
      name.textContent = category.name;
      label.append(checkbox, name);
      checklist.append(label);
    });
    categoryArea.append(categoryTitle, checklist);

    const actions = document.createElement("div");
    actions.className = "manager-actions";
    const coverLabel = document.createElement("label");
    coverLabel.className = "change-cover-button";
    coverLabel.textContent = "Change Cover";
    coverLabel.hidden = !user?.canManage;
    const coverInput = document.createElement("input");
    coverInput.type = "file";
    coverInput.accept = ".jpg,.jpeg,.png,image/jpeg,image/png";
    coverInput.onchange = () => changeManagedSongCover(song, coverInput);
    coverLabel.append(coverInput);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "manager-delete";
    remove.textContent = "🗑";
    remove.title = `Delete ${song.title}`;
    remove.setAttribute("aria-label", `Delete ${song.title}`);
    remove.onclick = () => deleteManagedSong(song);
    remove.hidden = !canDeleteSong(song);
    const likeButton = document.createElement("button");
    likeButton.type = "button";
    likeButton.className = "heart";
    likeButton.textContent = song.liked ? "♥" : "♡";
    likeButton.classList.toggle("liked", !!song.liked);
    likeButton.disabled = !canLikeSongs();
    likeButton.title = likeTitle(song);
    likeButton.onclick = () => like(song);
    actions.append(createQueueInjector(song), likeButton, coverLabel, remove);

    row.append(cover, details, categoryArea, actions);
    container.append(row);
  });
}
function ownedCategoriesOnly() {
  if (!user) return [];
  if (user.adminMode === "master") {
    return managerAccountFilter
      ? categories.filter(
          (category) => category.ownerId === managerAccountFilter.id,
        )
      : categories;
  }
  return categories.filter((category) => category.ownerId === user.id);
}
async function changeCategoryCover(category, fileInput) {
  const file = fileInput.files[0];
  if (!file) return;
  if (!/\.(?:jpe?g|png)$/i.test(file.name)) {
    fileInput.value = "";
    return alert("Choose a JPG or PNG category cover.");
  }
  if (file.size > 2 * 1024 * 1024) {
    fileInput.value = "";
    return alert("The category cover must be 2 MB or smaller.");
  }
  const body = new FormData();
  body.append("categoryCover", file);
  const response = await apiFetch(`/api/categories/${category.id}/cover`, {
    method: "PATCH",
    body,
  });
  const result = await response.json().catch(() => ({}));
  fileInput.value = "";
  if (!response.ok)
    return alert(result.error || "The category cover could not be changed.");
  const index = categories.findIndex((item) => item.id === category.id);
  if (index >= 0) categories[index] = result;
  render();
}
async function removeSongFromCategory(song, category) {
  const remainingOwnedCategoryIds = ownedCategoriesOnly()
    .filter((item) => item.id !== category.id)
    .filter((item) => (song.categoryIds || []).includes(item.id))
    .map((item) => item.id);
  const response = await apiFetch(`/api/songs/${song.id}/categories`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categoryIds: remainingOwnedCategoryIds }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    return alert(
      data.error || "The song could not be removed from this category.",
    );
  }
  const updated = await response.json();
  song.categoryIds = updated.categoryIds || [];
  for(const item of [...songs,...managedUploads,...adminCatalog,...savedSongs,...discoveryTracks.values()])if(item.id===song.id)item.categoryIds=song.categoryIds;
  render();
}
function renderMyCategoriesManager() {
  const container = $("#categoriesManager");
  if (!container) return;
  container.innerHTML = "";
  const ownedCategories = ownedCategoriesOnly();
  $("#managedCategoriesCount").textContent = `${ownedCategories.length} ${
    ownedCategories.length === 1 ? "category" : "categories"
  }`;
  if (!ownedCategories.length) {
    const empty = document.createElement("div");
    empty.className = "manager-empty";
    empty.textContent = "Create a category to manage its tracks here.";
    container.append(empty);
    return;
  }
  ownedCategories.forEach((category) => {
    const categorySongs = songs.filter((song) =>
      (song.categoryIds || []).includes(category.id),
    );
    const block = document.createElement("article");
    block.className = "managed-category-block";
    block.dataset.categoryId = category.id;
    block.dataset.reportId = category.id;
    block.dataset.reportName = category.name;
    block.dataset.reportType = "category";
    appendAdminBoostHearts(block, category);
    const heading = document.createElement("div");
    heading.className = "managed-category-heading";
    const name = document.createElement("h3");
    name.textContent = category.name;
    const total = document.createElement("span");
    total.textContent = `${categorySongs.length}/50 ${
      categorySongs.length === 1 ? "track" : "tracks"
    }`;
    const likeTotal = document.createElement("span");
    likeTotal.className = "manager-like-total";
    likeTotal.textContent = `♥ ${Number(category.likedCount || 0)} public ${Number(category.likedCount || 0) === 1 ? "like" : "likes"}`;
    const headingActions = document.createElement("div");
    headingActions.className = "managed-category-actions";
    const changeCover = document.createElement("label");
    changeCover.className = "change-category-cover";
    changeCover.textContent = "Change Category Cover";
    changeCover.hidden = !user?.canManage;
    const coverInput = document.createElement("input");
    coverInput.type = "file";
    coverInput.accept = ".jpg,.jpeg,.png,image/jpeg,image/png";
    coverInput.onchange = () => changeCategoryCover(category, coverInput);
    changeCover.append(coverInput);
    const deleteCategoryButton = document.createElement("button");
    deleteCategoryButton.type = "button";
    deleteCategoryButton.className = "manager-delete-category";
    deleteCategoryButton.textContent = "🗑 Delete Category";
    deleteCategoryButton.title = `Delete ${category.name}`;
    deleteCategoryButton.onclick = () =>
      deleteCategory(category.id, category.name);
    headingActions.append(
      total,
      likeTotal,
      changeCover,
      deleteCategoryButton,
    );
    heading.append(name, headingActions);
    const list = document.createElement("div");
    list.className = "managed-category-tracks";
    if (!categorySongs.length) {
      const empty = document.createElement("p");
      empty.className = "managed-category-empty";
      empty.textContent = "No songs are assigned to this category.";
      list.append(empty);
    }
    categorySongs.forEach((song) => {
      const row = document.createElement("div");
      row.className = "managed-category-track";
      row.dataset.songId = song.id;
      row.dataset.reportId = song.id;
      row.dataset.reportName = song.title;
      row.dataset.reportType = "song";
      appendAdminBoostHearts(row, song);
      const artwork = document.createElement("div");
      artwork.className = "manager-track-cover";
      artwork.textContent = "◎";
      if (song.coverUrl) {
        artwork.textContent = "";
        const img=document.createElement("img");
    img.loading="lazy"; img.decoding="async"; img.alt=""; img.src=song.coverUrl; artwork.append(img);
      }
      const playButton = document.createElement("button");
      playButton.type = "button";
      playButton.className = "inline-play";
      playButton.textContent =
        currentId === song.id && !audio.paused ? "⏸" : "▶";
      playButton.setAttribute("aria-label", `Play ${song.title}`);
      playButton.onclick = () =>
        toggleSong(song, categorySongs, `manager-category:${category.id}`);
      artwork.append(playButton);
      const details = document.createElement("span");
      const title = document.createElement("b");
      title.textContent = song.title;
      const source = document.createElement("small");
      source.textContent =
        song.ownerId === user.id || song.uploadedBy === user.id
          ? "Your upload"
          : "D50 global catalog";
      const songLikes = document.createElement("small");
      songLikes.className = "manager-like-total";
      songLikes.textContent = `♥ ${Number(song.likedCount || 0)} public ${Number(song.likedCount || 0) === 1 ? "like" : "likes"}`;
      details.append(title, source, songLikes, createQueueInjector(song));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "remove-category-track";
      remove.textContent = "×";
      remove.title = `Remove ${song.title} from ${category.name}`;
      remove.setAttribute(
        "aria-label",
        `Remove ${song.title} from ${category.name}`,
      );
      remove.onclick = () => removeSongFromCategory(song, category);
      remove.hidden = !user?.canManage;
      const likeButton = document.createElement("button");
      likeButton.type = "button";
      likeButton.className = "heart";
      likeButton.textContent = song.liked ? "♥" : "♡";
      likeButton.classList.toggle("liked", !!song.liked);
      likeButton.disabled = !canLikeSongs();
      likeButton.title = likeTitle(song);
      likeButton.onclick = () => like(song);
      row.append(artwork, details, likeButton, remove);
      list.append(row);
    });
    block.append(heading, list);
    container.append(block);
  });
  updateActiveSong();
}
const MUSIC_GENRES = ["Pop","Electronic","House","Techno","Trance","Drum & Bass","Hip-Hop & Rap","Rock","Metal","R&B & Soul","Jazz","Classical","Ambient","Cinematic","Country","Folk","Reggae","Latin","Other"];
function genreSelect(select,value="") {
  select.replaceChildren(new Option("Not specified",""), ...MUSIC_GENRES.map(name=>new Option(name,name)));
  select.value=MUSIC_GENRES.includes(value)?value:"";
}
genreSelect($("#uploadGenre"));
let discoveryRequest=0, discoveryPage=1, discoveryTrackPage=1, discoveryTimer, discoveryGenre="", discoveryRelated="", discoveryMatches=[];
function openSimilarSongs(song) {
  clearTimeout(discoveryTimer);
  $("#query").value="";
  discoverFilter="songs"; discoveryGenre=""; discoveryRelated=song.id;
  $("#expandedPlayer").hidden=true;
  view("discover");
}
function renderGenreChips(genres) {
  const container=$("#discoveryGenres");
  container.replaceChildren();
  for(const item of [{name:"",count:null},...genres.filter(genre=>genre.count>0)]) {
    const button=document.createElement("button");
    button.type="button";
    button.textContent=(item.name==="untagged"?"Unclassified":item.name||"All genres")+(item.count===null?"":" · "+item.count);
    button.setAttribute("aria-pressed",String(discoveryGenre===item.name&&!discoveryRelated));
    button.disabled=item.count===0;
    button.onclick=()=>{clearTimeout(discoveryTimer); discoveryGenre=item.name;discoveryRelated="";$("#query").value="";loadDiscovery();};
    container.append(button);
  }
}
function renderDiscoveryArtists(container,artists,append=false) {
  if (!append) container.replaceChildren();
  for (const artist of artists) {
    const button=document.createElement("button"); button.type="button"; button.className="discovery-artist-card";
    if (artist.imageUrl) { const img=document.createElement("img");img.loading="lazy";img.src=artist.imageUrl;img.alt="";button.append(img); }
    else { const avatar=document.createElement("span");avatar.className="discovery-avatar";avatar.textContent="♪";button.append(avatar); }
    const title=document.createElement("strong");title.textContent=artist.name+(artist.verified?" ✓":"");
    const details=document.createElement("small");details.textContent=`${artist.tracks} tracks · ${artist.followers} followers${artist.following?" · Following":""}`;
    button.append(title,details);button.onclick=()=>openCreator(artist.id);container.append(button);
  }
  if (!container.children.length) container.textContent="No artists found.";
}
function hydrateDiscoverySongs(list) {
  const known=new Map([...discoveryTracks,...savedSongs.map(song=>[song.id,song]),...songs.map(song=>[song.id,song])]);
  return list.map(song=>{
    const existing=known.get(song.id);
    if (existing && !pendingLikeUpdates.has(likeUpdateKey("song",song.id))) Object.assign(existing,song);
    const value=existing||song;discoveryTracks.set(song.id,value);return value;
  });
}
function discoverySongRows(container,list,chart=false) {
  const hydrated=hydrateDiscoverySongs(list);
  rows(container,hydrated);
  if (!hydrated.length) container.textContent="No tracks yet.";
  [...container.children].forEach((row,index)=>{
    const heading=row.querySelector("b");if(!heading)return;
    if(chart){heading.prepend(document.createTextNode(`#${index+1} · `));const stats=document.createElement("small");stats.textContent=`${list[index].chartStreams||0} streams`;heading.after(stats);}
    const reason=list[index].recommendationReason;
    if(reason){const label=document.createElement("small");label.className="recommendation-reason";label.textContent=reason;heading.after(label);}
  });
}
// Home and Discover display the exact same server-ranked weekly chart.
function setHomeChart(list) {
  homeChart=hydrateDiscoverySongs(Array.isArray(list)?list:[]);
  if(!$("#home").hidden && homeCategoryFilter==="all") {
    renderHomeSongRows(true);
    updateActiveSong();
  }
}
async function loadHomeChart(generation=catalogGeneration) {
  const request=++homeChartRequest, owner=user?.id;
  try {
    const response=await apiFetch("/api/discovery?mode=home",{cache:"no-store"});
    if(!response.ok)throw Error("Chart unavailable");
    const data=await response.json();
    if(request!==homeChartRequest||generation!==catalogGeneration||owner!==user?.id)return;
    homeDiscovery={hall:hydrateDiscoverySongs(data.hall||[]),rising:data.rising||[],gems:hydrateDiscoverySongs(data.gems||[]),spotlights:data.spotlights||[],gemsAvailable:data.gemsAvailable===true};
    homeChartState="ready";
    setHomeChart(data.charts);
  }catch(error){
    if(request!==homeChartRequest||generation!==catalogGeneration||owner!==user?.id)return;
    homeChartState="error";
    if(!$("#home").hidden)renderHomeSongRows(true);
  }
}
async function loadDiscovery(append=false,moreTracks=false) {
  const request=++discoveryRequest;
  const query=$("#query").value.trim(), owner=user?.id, genre=discoveryGenre, related=discoveryRelated;
  const browsing=Boolean(query||genre||related||discoverFilter==="songs");
  const filter=discoverFilter;
  const page=append?discoveryPage+1:moreTracks?discoveryPage:1;
  const trackPage=moreTracks?discoveryTrackPage+1:append?discoveryTrackPage:1;
  $("#discoveryStatus").textContent="Loading…";$("#discoveryMore").disabled=true;$("#discoveryMoreTracks").disabled=true;
  try {
    const params=new URLSearchParams({q:query,page,trackPage});
    if(filter==="songs"&&!query&&!genre&&!related)params.set("mode","tracks");
    if(genre)params.set("genre",genre);
    if(related)params.set("related",related);
    if(append&&!browsing)params.set("mode","artists");
    const response=await apiFetch("/api/discovery?"+params,{cache:"no-store"});
    const data=await response.json();
    if(request!==discoveryRequest||user?.id!==owner||$("#discover").hidden)return;
    if(!response.ok)throw new Error(data.error||"Discovery unavailable.");
    discoveryPage=page;discoveryTrackPage=trackPage;
    for(const button of $$("#discoverFilters button"))button.setAttribute("aria-pressed",String(button.dataset.searchFilter===filter));
    $(".genre-browser").hidden=!(filter==="genres"||filter==="all");
    renderGenreChips((data.genres||[]).filter(item=>filter!=="genres"||!query||item.name.toLowerCase().includes(query.toLowerCase())));
    $("#discoverCreatorPanel").hidden=!(filter==="creators"||filter==="all");
    $("#discoverCategoryPanel").hidden=!(filter==="categories"||(filter==="all"&&query));
    $("#discoverAlbumPanel").hidden=!(filter==="albums"||(filter==="all"&&query));
    if(!$("#discoverCategoryPanel").hidden){
      const container=$("#discoverCategoryResults");container.replaceChildren();
      for(const category of categories.filter(item=>item.name.toLowerCase().includes(query.toLowerCase())).slice(0,24)){
        const button=document.createElement("button");button.type="button";button.className="discovery-artist-card";button.textContent=category.name;
        button.onclick=()=>{homeCategoryFilter=category.id;view("home");};container.append(button);
      }
      if(!container.children.length)container.textContent="No matching categories.";
    }
    if(!$("#discoverAlbumPanel").hidden&&!append&&!moreTracks){
      const container=$("#discoverAlbums");container.textContent="Loading albums…";
      musicApi("/api/releases?"+new URLSearchParams({type:"album",q:query})).then(items=>{
        if(request===discoveryRequest)renderReleases(container,items);
      }).catch(()=>{if(request===discoveryRequest)container.textContent="Could not load albums.";});
    }
    if(!moreTracks)renderDiscoveryArtists($("#discoveryArtists"),data.artists,append);
    $("#discoveryMore").hidden=!data.hasMore;
    $("#discoveryMatches").hidden=!browsing||!(filter==="all"||filter==="songs"||Boolean(genre));$("#discoveryDefault").hidden=browsing||filter!=="all";
    $("#discoveryMoreTracks").hidden=!browsing||!data.hasMoreTracks;
    if(browsing && !append){
      $("#discoveryMatchTitle").textContent=related?"Similar to "+data.relatedTitle:genre?(genre==="untagged"?"Unclassified tracks":genre+" tracks"):"Matching tracks";
      if(!moreTracks)discoveryMatches=[];
      const known=new Set(discoveryMatches.map(song=>song.id));
      discoveryMatches.push(...data.searchTracks.filter(song=>!known.has(song.id)));
      discoverySongRows($("#discoverySearchTracks"),discoveryMatches);
    }
    else if(!browsing&&!append&&filter==="all"){
      loadDiscoverReleases();
      discoverySongRows($("#discoveryFollowingTracks"),data.newFromFollowing);
      setHomeChart(data.charts);
      discoverySongRows($("#discoveryCharts"),data.charts,true);
      discoverySongRows($("#discoveryRecommended"),data.recommended);
      if(chartScrollRequested){chartScrollRequested=false;$("#discoveryCharts").scrollIntoView({block:"start",behavior:"smooth"});}
    }
    $("#discoveryStatus").textContent="";
  } catch(error){if(request===discoveryRequest)$("#discoveryStatus").textContent=error.message;}
  finally{if(request===discoveryRequest){$("#discoveryMore").disabled=false;$("#discoveryMoreTracks").disabled=false;}}
}
$("#discoveryMore").onclick=()=>loadDiscovery(true);
$("#discoveryMoreTracks").onclick=()=>loadDiscovery(false,true);
$("#refreshDiscovery").onclick=()=>loadDiscovery();
async function loadFollowingLibrary(){
  const container=$("#libraryFollowing"), owner=user?.id;
  container.replaceChildren();
  if(!owner){container.textContent="Sign in to follow artists.";return;}
  try{
    const response=await apiFetch("/api/discovery?mode=following",{cache:"no-store"});const data=await response.json();
    if(user?.id!==owner)return;
    if(!response.ok)throw new Error("Could not load followed artists.");
    renderDiscoveryArtists(container,data.following);
  }catch(error){if(user?.id===owner)container.textContent=error.message;}
}
function renderCategories() {
  if (activeCategory) {
    const list = songs.filter((song) =>
      (song.categoryIds || []).includes(activeCategory.id),
    );
    rows($("#categorySongs"), list);
  }
}
async function load() {
  const generation = ++catalogGeneration, owner = user?.id;
  songPage = 0; songCursor = null;
  homeChart=[];homeDiscovery={hall:[],rising:[],gems:[],spotlights:[],gemsAvailable:false};homeChartState="loading";homeChartRequest++;
  songsHaveMore = true; songsPageLoading = true;
  updateSongLoadStatus();
  let failure = "";
  try {
    const [sr,cr,ur,lr] = await Promise.all([
      apiFetch(`/api/songs?cursor=start&limit=${SONG_PAGE_SIZE}`),
      apiFetch("/api/categories"),
      user ? apiFetch("/api/my-uploads") : Promise.resolve(null),
      user ? apiFetch("/api/library/songs",{cache:"no-store"}) : Promise.resolve(null),
    ]);
    if (!sr.ok || !cr.ok || (ur && !ur.ok) || (lr && !lr.ok)) throw Error("Catalog unavailable");
    const [newSongs,newCategories,newUploads,newSaved] = await Promise.all([
      sr.json(),cr.json(),ur?ur.json():[],lr?lr.json():[]
    ]);
    if(generation!==catalogGeneration || owner!==user?.id) return;
    songs=newSongs;categories=newCategories;managedUploads=newUploads;
    const byId=new Map(songs.map(song=>[song.id,song]));
    savedSongs=newSaved.map(song=>byId.get(song.id)||song);
    songPage=1; songCursor=sr.headers.get("X-Next-Cursor");
    songsHaveMore=sr.headers.get("X-Has-More")==="true";
    syncFreeUploadCapacityFromManagedUploads();
    render();
    loadHomeChart(generation);
    if(user?.adminMode==="master"&&!$("#upload").hidden)loadAdminCatalog();
    openInitialArtist();
    if(user){refreshNotifications();apiFetch("/api/storage-status").then(async r=>r.ok?await r.json():null).then(result=>{if(generation===catalogGeneration&&owner===user?.id)$("#storageLabel").textContent=result?.mode==="cloud"?"Cloud (R2)":result?.mode==="local"?"Local":result?.mode==="unavailable"?"Unavailable":"Unknown";}).catch(()=>{});}
  } catch(error) {
    console.error(error);
    failure="Could not load songs. Select Load more songs to retry.";
  } finally {
    if(generation===catalogGeneration && owner===user?.id) {
      songsPageLoading=false;
      updateSongLoadStatus(failure);
    }
  }
}

function updateSongLoadStatus(message = "") {
  const sentinel = $("#songLoadSentinel");
  const status = $("#songLoadStatus");
  if (!sentinel || !status) return;
  sentinel.hidden = !songsHaveMore && !songsPageLoading;
  const button = $("#loadMoreSongs");
  if (button) {
    button.hidden = !songsHaveMore;
    button.disabled = songsPageLoading;
  }
  status.textContent = message || (songsPageLoading
    ? "Loading more songs…"
    : songsHaveMore
      ? "Scroll to load more songs"
      : "All songs loaded");
}

async function loadNextSongPage() {
  if (songsPageLoading || !songsHaveMore || $("#home").hidden) return;
  if (songPage < 1) return load();
  const generation=catalogGeneration, owner=user?.id;
  songsPageLoading = true;
  updateSongLoadStatus();
  const nextPage = songPage + 1;
  let failure = "";
  try {
    const response = await apiFetch(
      `/api/songs?page=${nextPage}&limit=${SONG_PAGE_SIZE}${songCursor?"&cursor="+encodeURIComponent(songCursor):""}`,
    );
    if (!response.ok) throw new Error("Could not load more songs.");
    const nextSongs = await response.json();
    if(generation!==catalogGeneration || owner!==user?.id) return;
    const savedById=new Map(savedSongs.map(song=>[song.id,song]));
    const knownIds = new Set(songs.map((song) => song.id));
    songs.push(...nextSongs.filter((song) => !knownIds.has(song.id)).map((song) => {
      const saved = savedById.get(song.id);
      if (!saved) return song;
      if (!pendingLikeUpdates.has(likeUpdateKey("song", song.id)))
        Object.assign(saved, song);
      return saved;
    }));
    const currentCatalog=new Map(songs.map(song=>[song.id,song]));
    homeChart=homeChart.map(song=>currentCatalog.get(song.id)||song);
    homeDiscovery.hall=homeDiscovery.hall.map(song=>currentCatalog.get(song.id)||song);
    homeDiscovery.gems=homeDiscovery.gems.map(song=>currentCatalog.get(song.id)||song);
    songPage = nextPage;
    songCursor=response.headers.get("X-Next-Cursor");
    songsHaveMore = response.headers.get("X-Has-More") === "true";
    renderHomeSongRows(true);
    $("#count").textContent=managedUploads.length;
    if(!$("#upload").hidden) renderUploadedSongsManager();
    renderCategories();
    updateActiveSong();
  } catch (error) {
    console.error(error);
    failure = "Could not load more songs. Select Load more songs to retry.";
  } finally {
    if(generation===catalogGeneration && owner===user?.id) {
      songsPageLoading=false;
      updateSongLoadStatus(failure);
    }
  }
}
// A scroll gesture can fetch one page; an already-visible sentinel never loops.
const catalogScrollPositions=new WeakMap();
document.addEventListener("scroll",event=>{
  const target=event.target;
  if(!target || $("#home").hidden || (target!==document && !target.contains?.($("#songLoadSentinel")))) return;
  const top=target===document?window.scrollY:target.scrollTop;
  const before=catalogScrollPositions.get(target)||0;
  catalogScrollPositions.set(target,top);
  if(top<=before || top<=0) return;
  const rect=$("#songLoadSentinel").getBoundingClientRect();
  if(rect.top<window.innerHeight+250 && rect.bottom>0) loadNextSongPage();
},{capture:true,passive:true});
$("#loadMoreSongs")?.addEventListener("click", loadNextSongPage);
$("#createCategory").onclick = () => {
  if (!user) return showAuth(true);
  if (!user.canCreateCategories) return showPremium();
  if (
    user.adminMode !== "master" &&
    categories.filter((category) => category.ownerId === user.id).length >= 5
  ) {
    return alert("You have reached your limit of 5 custom categories!");
  }
  $("#createCategoryForm").reset();
  $("#newCategoryCoverName").textContent = "Choose image";
  $("#createCategoryMessage").textContent = "";
  $("#createCategoryModal").hidden = false;
  $("#newCategoryName").focus();
};
$("#newCategoryCover").onchange = (event) => {
  $("#newCategoryCoverName").textContent =
    event.target.files[0]?.name || "Choose image";
};
$("#createCategoryForm").onsubmit = async (event) => {
  event.preventDefault();
  const name = cleanText($("#newCategoryName").value, 50);
  if (!name) return;
  const cover = $("#newCategoryCover").files[0];
  if (cover && !/\.(?:jpe?g|png)$/i.test(cover.name))
    return ($("#createCategoryMessage").textContent =
      "Choose a JPG or PNG category cover.");
  if (cover?.size > 2 * 1024 * 1024)
    return ($("#createCategoryMessage").textContent =
      "The category cover must be 2 MB or smaller.");
  const body = new FormData();
  body.append("name", name);
  if (cover) body.append("categoryCover", cover);
  $("#createCategoryMessage").textContent = "Creating…";
  const response = await apiFetch("/api/categories", {
    method: "POST",
    body,
  });
  if (response.ok) {
    categories.push(await response.json());
    hideModals();
    render();
  } else {
    const data = await response.json().catch(() => ({}));
    if (data.code === "CATEGORY_LIMIT")
      return alert("You have reached your limit of 5 custom categories!");
    $("#createCategoryMessage").textContent =
      data.error || "The category could not be created.";
  }
};
$("#query").oninput = (e) => {
  discoveryRelated="";discoveryGenre="";
  clearTimeout(discoveryTimer); discoveryRequest++;
  $$("main > section").forEach(x=>x.hidden=x.id!=="discover");
  discoveryTimer=setTimeout(()=>loadDiscovery(),250);
};
$("#file").onchange = (e) =>
  ($("#title").value = e.target.files[0]?.name.replace(/\.[^.]+$/, "") || "");
$("#cover").onchange = (event) => {
  $("#coverName").textContent =
    event.target.files[0]?.name || "Choose cover image · maximum 2 MB";
};
$("#form").onsubmit = async (e) => {
  e.preventDefault();
  if (!user) return showAuth(true);
  if (e.currentTarget.dataset.capacityLocked === "true") {
    renderFreeUploadCapacity();
    return;
  }
  if (user.banned)
    return ($("#message").textContent =
      "This account cannot upload new music.");
  const audioFile = $("#file").files[0];
  const coverFile = $("#cover").files[0];
  if (!audioFile) return ($("#message").textContent = "Choose an audio file.");
  if (audioFile.size > 15 * 1024 * 1024)
    return ($("#message").textContent = "The song must be 15 MB or smaller.");
  if (coverFile?.size > 2 * 1024 * 1024)
    return ($("#message").textContent =
      "The cover image must be 2 MB or smaller.");
  $("#title").value = cleanText($("#title").value, 120);
  $("#message").textContent = "Saving…";
  let r = await apiFetch("/api/songs", {
      method: "POST",
      body: new FormData(e.target),
    }),
    d = await r.json();
  if (!r.ok) {
    $("#message").textContent = d.error || "The upload could not be saved.";
    if (
      d.code === "FREE_PENDING_QUEUE_FULL" ||
      d.code === "FREE_APPROVED_CAPACITY_FULL"
    ) {
      const profileResponse = await apiFetch("/api/auth/me", {
        cache: "no-store",
      });
      if (profileResponse.ok) Object.assign(user, await profileResponse.json());
      renderFreeUploadCapacity();
    }
    return;
  }
  if (d.uploadCapacity) Object.assign(user, d.uploadCapacity);
  $("#message").textContent = "Published and ready to play.";
  e.target.reset();
  $("#coverName").textContent = "Choose cover image · maximum 2 MB";
  await load();
};
function syncExpandedPlayer(){
  const song=active();$("#expandedTitle").textContent=song?.title||"Choose a song";$("#expandedArtist").textContent=song?.uploaderName||"";
  const artwork=$("#expandedArt");artwork.replaceChildren();
  if(song?.coverUrl){const img=document.createElement("img");img.src=song.coverUrl;img.alt="";artwork.append(img);}else artwork.textContent="♪";
  $("#expandedPlay").textContent=audio.paused?"▶":"Ⅱ";$("#expandedPlay").setAttribute("aria-label",audio.paused?"Play":"Pause");
  $("#expandedSimilar").disabled=!song;$("#expandedShare").disabled=!song;$("#expandedLike").disabled=!song||!canLikeSongs();$("#expandedLike").textContent=song?.liked?"♥ Liked":"♡ Like";
  $("#expandedShuffle").setAttribute("aria-pressed",String(shuffleOn));$("#expandedShuffle").textContent=shuffleOn?"Shuffle on":"Shuffle off";
}
$("#expandPlayer").onclick=()=>{syncExpandedPlayer();syncProgress();$("#expandedPlayer").hidden=false;$("#expandedClose").focus();};
$("#expandedClose").onclick=()=>{$("#expandedPlayer").hidden=true;$("#expandPlayer").focus();};
$("#expandedPlay").onclick=()=>$("#play").click();
$("#expandedPrev").onclick=()=>$("#prev").click();
$("#expandedNext").onclick=()=>$("#next").click();
$("#expandedShuffle").onclick=()=>{$("#shuffle").click();syncExpandedPlayer();};
$("#expandedLike").onclick=()=>{$("#playerLike").click();syncExpandedPlayer();};
$("#expandedSimilar").onclick=()=>{const song=active();if(song)openSimilarSongs(song);};
$("#expandedShare").onclick=()=>{const song=active();if(song)openSharePanel("song",song.id,song.title);};
$("#expandedSeek").oninput=event=>{if(Number.isFinite(audio.duration))audio.currentTime=Math.min(Number(event.target.value),user?audio.duration:10);syncProgress();};
// Keep the phone's player tucked away until audio actually starts.
audio.addEventListener("playing", () => {
  if (currentId !== null && !audio.paused) document.body.classList.add("has-started-track");
});
function resetPlayerVisibility() {
  document.body.classList.remove("has-started-track");
  $("#expandedPlayer").hidden = true;
}
function updatePlayButton() {
  $("#play").textContent = audio.paused ? "▶" : "Ⅱ";
  $("#play").setAttribute("aria-label", audio.paused ? "Play" : "Pause");
  updateInlinePlayButtons();
  if (!$("#expandedPlayer").hidden) syncExpandedPlayer();
}
$("#play").onclick = () => {
  if (!audio.paused) {
    audio.pause();
    return;
  }
  const song = active();
  if (!song) return;
  if (!user && !guestPreviewActive) {
    const currentScope = queue
      .map(queueSongById)
      .filter(Boolean);
    play(song, currentScope.length ? currentScope : songs, queueScope);
    return;
  }
  beginManualPlayback();
  if(audio.ended)audio.currentTime=0;
  audio.play().catch(()=>{});
};
audio.addEventListener("play", () => {
  if(playbackStopReason){audio.pause();return;}
  if(!lastPlaybackActivity)lastPlaybackActivity=Date.now();
  updatePlayButton();
  updateMediaSessionMetadata(active());
  updateMediaSessionPlaybackState();
});
audio.addEventListener("pause", () => {
  updatePlayButton();
  updateMediaSessionPlaybackState();
});
audio.addEventListener("ended", updatePlayButton);
audio.addEventListener("ended", () => {
  if(checkPlaybackDeadline(Date.now(),true)) return;
  if (!user) {
    guestPreviewActive = false;
    if (guestListenCount >= 5) showAccountGate();
    return;
  }
  if (user && !user.premium && user.listenCount >= user.freeListenLimit) {
    showPremium(true);
    return;
  }
  step(1, { immediateBackgroundTransition: true, automatic:true });
});
$("#playerLike").onclick = () => active() && like(active());
$("#shuffle").onclick = () => {
  shuffleOn = !shuffleOn;
  $("#shuffle").classList.toggle("shuffle-on", shuffleOn);
  $("#shuffle").setAttribute("aria-pressed", String(shuffleOn));
  if (currentId) fillNextUp([]);
};
function step(n, options = {}) {
  const activeScope = queueScope;
  const available = queueSongs();
  if (n > 0 && nextUpIds.some(Boolean)) {
    const firstIndex=nextUpIds.findIndex(id=>id&&queueSongById(id));
    const scheduled = firstIndex>=0?queueSongById(nextUpIds[firstIndex]):null;
    if (scheduled) {
      const nextScope = available.some((song) => song.id === scheduled.id)
        ? available
        : [...available, scheduled];
      return play(scheduled, nextScope, activeScope, null, {...options,consumeQueueIndex:firstIndex,consumeQueueVersion:queueSlotVersions[firstIndex]});
    }
  }
  if (!available.length) return;
  if (shuffleOn) {
    const choices = available.filter((song) => song.id !== currentId);
    if (!choices.length) return;
    const randomNext = choices[Math.floor(Math.random() * choices.length)];
    return play(randomNext, available, activeScope, null, options);
  }
  let index = available.findIndex((song) => song.id === currentId);
  if (index < 0) index = n > 0 ? -1 : 0;
  const nextIndex = (index + n + available.length) % available.length;
  return play(available[nextIndex], available, activeScope, null, options);
}
$("#prev").onclick = () => step(-1);
$("#next").onclick = () => step(1);
const HOME_HERO_DISMISSED_KEY = "d50_home_hero_dismissed";
const homeHero = $("#homeHero");

function dismissHomeHero() {
  prefSet(HOME_HERO_DISMISSED_KEY, "true");
  homeHero.classList.add("hero-dismissed");
  homeHero.setAttribute("aria-hidden", "true");
}

if (prefGet(HOME_HERO_DISMISSED_KEY) === "true")
  dismissHomeHero();

$("#start").onclick = () => {
  dismissHomeHero();
  if (songs[0]) play(songs[0]);
};

function configureMediaSession() {
  if (!("mediaSession" in navigator)) return;

  // Do not advertise podcast-style 10-second seek controls. Removing these
  // actions lets supported lock screens prioritize Previous/Next Track.
  ["seekbackward", "seekforward"].forEach((action) => {
    try {
      navigator.mediaSession.setActionHandler(action, null);
    } catch (error) {
      console.debug(`Media Session action ${action} is unavailable.`, error);
    }
  });

  const actions = {
    play: () => {
      const song = active();
      if (!song) return;
      if(audio.paused) $("#play").click();
    },
    pause: () => audio.pause(),
    previoustrack: () => step(-1, { immediateBackgroundTransition: true }),
    nexttrack: () => step(1, { immediateBackgroundTransition: true }),
  };
  Object.entries(actions).forEach(([action, handler]) => {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (error) {
      console.debug(`Media Session action ${action} is unavailable.`, error);
    }
  });
}
configureMediaSession();

let progressAnimationFrame = 0;
function syncProgress() {
  checkPlaybackDeadline();
  if (!user && guestPreviewActive && audio.currentTime >= 10) {
    guestPreviewActive = false;
    audio.pause();
    if (Number.isFinite(audio.duration))
      audio.currentTime = Math.min(10, audio.duration);
    if (guestListenCount >= 5) showAccountGate();
  }
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  $("#seek").max = String(user ? duration : Math.min(10,duration));
  $("#seek").value = String(duration ? audio.currentTime : 0);
  $("#timer").textContent =
    fmt(audio.currentTime) + " / " + fmt(audio.duration);
  $("#expandedSeek").max=String(user?duration:Math.min(10,duration));
  $("#expandedSeek").value=String(duration?audio.currentTime:0);
  $("#expandedTime").textContent=$("#timer").textContent;
}
function startProgressAnimation() {
  cancelAnimationFrame(progressAnimationFrame);
  const tick = () => {
    syncProgress();
    if (!audio.paused && !audio.ended)
      progressAnimationFrame = requestAnimationFrame(tick);
  };
  tick();
}
audio.addEventListener("play", startProgressAnimation);
audio.addEventListener("pause", () => {
  cancelAnimationFrame(progressAnimationFrame);
  syncProgress();
});
audio.addEventListener("ended", () => {
  cancelAnimationFrame(progressAnimationFrame);
  syncProgress();
});
audio.addEventListener("loadedmetadata", syncProgress);
audio.addEventListener("durationchange", syncProgress);
audio.addEventListener("timeupdate", syncProgress);
$("#seek").oninput = (event) => {
  if (Number.isFinite(audio.duration))
    audio.currentTime = Math.min(Number(event.target.value), user ? audio.duration : 10);
  syncProgress();
};
$("#volume").oninput = (e) => {const volume=e.target.value/100; if(sleepFadeVolume!==null)sleepFadeVolume=volume; audio.volume=volume;};
audio.volume = 0.68;

function showPremium(blocking = false) {
  $("#expandedPlayer").hidden=true;
  $("#sharePanel").hidden=true;
  $("#premiumModal").classList.toggle("blocking", blocking);
  $("#premiumModal").hidden = false;
}

let groupSubscriptionState = null;

async function copyGroupToken(token, button) {
  try {
    await navigator.clipboard.writeText(token);
  } catch {
    const helper = document.createElement("textarea");
    helper.value = token;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    document.execCommand("copy");
    helper.remove();
  }
  const originalText = button.textContent;
  button.textContent = "Copied!";
  button.classList.add("text-cyan-200");
  window.setTimeout(() => {
    button.textContent = originalText;
    button.classList.remove("text-cyan-200");
  }, 1400);
}

function renderGroupSubscription(state) {
  groupSubscriptionState = state;
  $("#groupMemberCount").textContent = `${state.activeMemberCount} of ${state.totalSlots} slots`;
  const memberList = $("#groupMemberList");
  memberList.replaceChildren();
  [state.owner, ...state.members].forEach((member, index) => {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.035] p-4";
    const details = document.createElement("div");
    details.className = "min-w-0";
    const label = document.createElement("p");
    label.className = "m-0 text-xs text-slate-500";
    label.textContent = `Slot ${index + 1}`;
    const email = document.createElement("p");
    email.className = "mt-1 truncate font-medium text-slate-100";
    email.textContent = member.email;
    details.append(label, email);
    row.append(details);
    if (member.owner) {
      const ownerBadge = document.createElement("span");
      ownerBadge.className = "shrink-0 rounded-full bg-amber-400/10 px-3 py-1 text-xs font-semibold text-amber-200";
      ownerBadge.textContent = "👑 Owner";
      row.append(ownerBadge);
    } else if (state.canManage) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "shrink-0 rounded-xl border border-rose-400/30 bg-rose-400/10 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-400/20";
      remove.textContent = "Remove";
      remove.onclick = () => removeGroupMember(member.id, remove);
      row.append(remove);
    }
    memberList.append(row);
  });

  const tokens = state.unusedTokens || [];
  const list = $("#groupTokenList");
  list.replaceChildren();
  if (!tokens.length) {
    const empty = document.createElement("div");
    empty.className = "rounded-2xl border border-dashed border-white/10 bg-white/[0.025] p-4 text-sm text-slate-400";
    empty.textContent = state.canManage
      ? "No paid invitation slots are available. Buy an extra slot to generate one code."
      : "No invitation code is available on this account.";
    list.append(empty);
  }
  tokens.forEach((token, index) => {
    const row = document.createElement("div");
    row.className =
      "flex flex-col gap-3 rounded-2xl border border-dashed border-cyan-300/20 bg-cyan-300/[0.035] p-4 sm:flex-row sm:items-center sm:justify-between";

    const details = document.createElement("div");
    details.className = "min-w-0";
    const label = document.createElement("p");
    label.className = "m-0 text-xs text-slate-500";
    label.textContent = `Paid empty slot ${state.activeMemberCount + index + 1}`;
    const code = document.createElement("code");
    code.className = "mt-1 block font-mono text-base font-bold tracking-[0.14em] text-cyan-100";
    code.textContent = token.code;
    details.append(label, code);

    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className =
      "shrink-0 rounded-xl border border-cyan-300/25 bg-cyan-300/10 px-4 py-2.5 text-xs font-bold text-cyan-100 transition hover:bg-cyan-300/20";
    copyButton.textContent = "Copy Code";
    copyButton.onclick = () => copyGroupToken(token.code, copyButton);
    row.append(details, copyButton);
    list.append(row);
  });
}

async function openGroupSubscription() {
  if (!user) return showAccountGate();
  $("#groupTokenMessage").textContent = "";
  $("#groupSubscriptionModal").hidden = false;
  $("#closeGroupSubscription").focus();
  $("#groupMemberList").innerHTML = '<p class="text-sm text-slate-400">Loading paid slots…</p>';
  $("#groupTokenList").replaceChildren();
  const response = await apiFetch("/api/subscription/group");
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    $("#groupTokenMessage").textContent =
      result.error || "Your subscription could not be loaded.";
    return;
  }
  renderGroupSubscription(result);
}

function closeGroupSubscription() {
  $("#groupSubscriptionModal").hidden = true;
}

$("#manageGroupSubscription").onclick = openGroupSubscription;
$("#mobileGroupSubscription").onclick = openGroupSubscription;
$("#closeGroupSubscription").onclick = closeGroupSubscription;
$("#groupSubscriptionModal").onclick = (event) => {
  if (event.target === $("#groupSubscriptionModal")) closeGroupSubscription();
};
async function removeGroupMember(memberId, button) {
  button.disabled = true;
  const response = await apiFetch(`/api/subscription/family-members/${encodeURIComponent(memberId)}`, {
    method: "DELETE",
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    button.disabled = false;
    $("#groupTokenMessage").textContent = result.error || "The member could not be removed.";
    return;
  }
  renderGroupSubscription(result);
  $("#groupTokenMessage").textContent =
    "The member was removed. Your paid slot is available again with the same code.";
}
$("#redeemGroupTokenForm").onsubmit = async (event) => {
  event.preventDefault();
  const input = $("#groupTokenInput");
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  const enteredCode = input.value.trim();
  if (!enteredCode) return;
  submit.disabled = true;
  $("#groupTokenMessage").className =
    "mb-0 mt-3 min-h-5 text-sm text-slate-400";
  $("#groupTokenMessage").textContent = "Checking code…";
  try {
    const response = await apiFetch("/api/subscription/redeem-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: enteredCode }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#groupTokenMessage").textContent =
        result.error || "That code could not be activated.";
      $("#groupTokenMessage").className =
        "mb-0 mt-3 min-h-5 text-sm text-rose-300";
      return;
    }
    user = result.user;
    input.value = "";
    $("#groupTokenMessage").textContent =
      result.type === "premium"
        ? `Premium activated for ${result.durationDays} days.`
        : "Family invitation accepted. Premium access is active.";
    $("#groupTokenMessage").className =
      "mb-0 mt-3 min-h-5 text-sm text-emerald-300";
    updateProfile();
    const groupResponse = await apiFetch("/api/subscription/group");
    if (groupResponse.ok) renderGroupSubscription(await groupResponse.json());
  } catch {
    $("#groupTokenMessage").textContent =
      "The code could not be activated. Please try again.";
    $("#groupTokenMessage").className =
      "mb-0 mt-3 min-h-5 text-sm text-rose-300";
  } finally {
    submit.disabled = false;
  }
};
function maybeShowUploadWarning() {
  if (!user || user.adminMode || user.hasSeenUploadWarning) return;
  $("#uploadWarningText").textContent =
    "Only upload music and cover art you own or have all permissions to share and stream on D50. Unlicensed samples and cloned identifiable celebrity vocals are not allowed. Read the Terms before uploading; violations can lead to removal or account restrictions.";
  $("#uploadWarningMessage").textContent = "";
  document.body.classList.add("upload-warning-active");
  $("#uploadWarningModal").hidden = false;
  $("#confirmUploadWarning").focus();
}
$("#confirmUploadWarning").onclick = async () => {
  const button = $("#confirmUploadWarning");
  button.disabled = true;
  $("#uploadWarningMessage").textContent = "Saving your confirmation…";
  try {
    const response = await apiFetch("/api/auth/upload-warning/acknowledge", {
      method: "POST",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#uploadWarningMessage").textContent =
        data.error || "Your confirmation could not be saved.";
      return;
    }
    user = data;
    $("#uploadWarningModal").hidden = true;
    document.body.classList.remove("upload-warning-active");
    updateProfile();
  } catch {
    $("#uploadWarningMessage").textContent =
      "Your confirmation could not be saved. Please try again.";
  } finally {
    button.disabled = false;
  }
};
function hideModals() {
  $$(".modal").forEach((modal) => {
    if (modal.id === "uploadWarningModal" && !user?.hasSeenUploadWarning) return;
    modal.hidden = true;
  });
  if (pendingPreviewId) stopPendingPreview();
  if ($("#adminHubModal")) purgeAdminUi();
}
function showAccountGate() {
  $("#expandedPlayer").hidden=true;
  $("#sharePanel").hidden=true;
  audio.pause();
  signupMode = false;
  $("#authTitle").textContent = "Continue with D50";
  $("#authSubtitle").textContent =
    "Log in or create a free account to unlock five full songs.";
  $("#authSubmit").textContent = "Log in";
  $("#authSwitch").textContent = "New to D50? Create a free account";
  $("#authMessage").textContent = "";
  showAuth(false);
}
let logoClicks = [];
let adminLockCountdownTimer = null;
function formatAdminLockTime(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return String(minutes).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
}
function stopAdminLockCountdown() {
  if (adminLockCountdownTimer) clearInterval(adminLockCountdownTimer);
  adminLockCountdownTimer = null;
}
function showAdminLockCountdown(lockedUntil) {
  stopAdminLockCountdown();
  const update = () => {
    const remaining = Number(lockedUntil || 0) - Date.now();
    if (remaining <= 0) {
      stopAdminLockCountdown();
      if (user) user.adminLockedUntil = null;
      $("#adminPinTitle").textContent = "Admin access";
      $("#adminPinIntro").textContent =
        "The 15-minute freeze has ended. You may enter an Admin code again.";
      $("#adminPinForm").hidden = false;
      $("#adminPinMessage").textContent = "";
      return;
    }
    $("#adminPinMessage").textContent =
      "Try again in " + formatAdminLockTime(remaining) + ".";
  };
  $("#adminPinTitle").textContent = "Admin access frozen";
  $("#adminPinIntro").textContent =
    "Three failed attempts locked Admin code entry for 15 minutes.";
  $("#adminPinForm").hidden = true;
  $("#adminPinModal").hidden = false;
  update();
  adminLockCountdownTimer = setInterval(update, 1000);
}
$("#mainLogo").onclick = () => {
  const now = Date.now();
  logoClicks = logoClicks.filter((clickedAt) => now - clickedAt <= 3000);
  logoClicks.push(now);
  if (logoClicks.length !== 5) return;
  logoClicks = [];
  if (!user || !/@gmail\.com$/i.test(String(user.email || ""))) {
    alert("Access Denied: You must be logged in to access this feature.");
    return;
  }
  if (user.isAdminBanned) {
    alert("Admin access is permanently blocked for this account.");
    return;
  }
  if (Number(user.adminLockedUntil || 0) > Date.now()) {
    showAdminLockCountdown(user.adminLockedUntil);
    return;
  }
  stopAdminLockCountdown();
  $("#adminPinTitle").textContent = "Admin access";
  $("#adminPinIntro").textContent =
    "Enter your Admin PIN to unlock its assigned access mode.";
  $("#adminPinForm").hidden = false;
  $("#adminPinForm").reset();
  $("#adminPinMessage").textContent = "";
  $("#adminPinModal").hidden = false;
  $("#adminPin").focus();
};
$("#adminPinForm").onsubmit = async (event) => {
  event.preventDefault();
  if (!user) {
    $("#adminPinMessage").textContent =
      "Log in with a free account before unlocking Admin Mode.";
    return;
  }
  $("#adminPinMessage").textContent = "Checking…";
  const response = await apiFetch("/api/admin/unlock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: $("#adminPin").value }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (data.failedAttempts != null)
      user.adminFailedAttempts = Number(data.failedAttempts || 0);
    if (data.code === "ADMIN_ACCESS_FROZEN" && data.lockedUntil) {
      user.adminLockedUntil = Number(data.lockedUntil);
      showAdminLockCountdown(user.adminLockedUntil);
      return;
    }
    if (data.code === "ADMIN_ACCESS_BANNED") {
      user.isAdminBanned = true;
      user.adminLockedUntil = null;
      $("#adminPinModal").hidden = true;
      alert(data.error || "Admin access is permanently blocked for this account.");
      updateProfile();
      return;
    }
    $("#adminPinMessage").textContent =
      data.error || "Admin Mode could not be unlocked.";
    return;
  }
  user = data;
  hideModals();
  if (user.adminMode === "master" && !(await ensureAdminUi())) return;
  updateProfile();
  await load();
};
async function recordReportDecision(report,outcome,reason) {
  const response=await apiFetch("/api/reports/"+encodeURIComponent(report.id)+"/decision",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({outcome,reason})});
  if (!response.ok) throw new Error((await response.json()).error || "Could not record decision.");
}
async function dismissReport(report) {
  const reason=prompt("Explain why this notice is dismissed. This will be saved for review.");
  if (!reason?.trim()) return;
  try { await recordReportDecision(report,"dismissed",reason); await loadAdminHub(); }
  catch(error) { alert(error.message); }
}
async function deleteReportedSong(report, button) {
  const decision = prompt(`Explain why “${report.itemName || "this song"}” must be removed permanently.`);
  if (!decision?.trim()) return;
  button.disabled = true;
  try {
    const response = await apiFetch(
      `/api/songs/${encodeURIComponent(report.songId || report.itemId)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: decision }),
      },
    );
    if (!response.ok && response.status !== 404) return handleLocked(response);
    await recordReportDecision(report,"removed",decision);
    await Promise.all([loadAdminHub(), load()]);
  } catch(error) { alert(error.message); } finally {
    button.disabled = false;
  }
}
function renderAdminReports(reports) {
  const activePanel = $("#activeReportsPanel");
  const savedPanel = $("#savedReportsPanel");
  const freePanel = $("#freeUserReportsPanel");
  activePanel.innerHTML = "";
  savedPanel.innerHTML = "";
  freePanel.innerHTML = "";
  const decisions=$("#reportDecisionsPanel");
  decisions.replaceChildren();
  for (const report of reports.filter(item=>item.decision)) {
    const row=document.createElement("p");
    row.textContent=`${report.itemName} · ${report.decision.outcome} · ${report.decision.reason} · ${new Date(report.decision.at).toLocaleString()}`;
    decisions.append(row);
  }
  reports=reports.filter(item=>!item.decision);
  const freeReports = reports.filter(
    (report) => report.queueType === "free_user_active",
  );
  if (!freeReports.length) {
    freePanel.innerHTML =
      '<p class="admin-hub-empty">No active free-user or guest reports.</p>';
  } else {
    const heading = document.createElement("div");
    heading.className = "free-report-grid free-report-grid-heading";
    ["Reported Song Title", "Reason Provided", "Sender Username or IP Address", "Actions"].forEach(
      (label) => {
        const cell = document.createElement("b");
        cell.textContent = label;
        heading.append(cell);
      },
    );
    freePanel.append(heading);
    freeReports.forEach((report) => {
      const row = document.createElement("article");
      row.className = "free-report-grid free-report-grid-row";
      const title = document.createElement("span");
      title.textContent = report.itemName || "Unknown song";
      const reason = document.createElement("span");
      reason.textContent = report.reason || report.message || "No reason provided";
      const sender = document.createElement("span");
      sender.textContent =
        report.senderDisplay ||
        report.reporterEmail ||
        report.reporterIp ||
        "Unknown guest";
      const actions = document.createElement("div");
      actions.className = "free-report-actions";
      const deleteSong = document.createElement("button");
      deleteSong.type = "button";
      deleteSong.className = "delete-reported-song";
      deleteSong.textContent = "Delete Song";
      deleteSong.onclick = () => deleteReportedSong(report, deleteSong);
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "dismiss-report";
      dismiss.textContent = "Dismiss Report";
      dismiss.onclick = () => dismissReport(report);
      actions.append(deleteSong, dismiss);
      row.append(title, reason, sender, actions);
      freePanel.append(row);
    });
  }
  const appendReports = (items, panel, emptyMessage) => {
    if (!items.length) {
      panel.innerHTML = `<p class="admin-hub-empty">${emptyMessage}</p>`;
      return;
    }
    items.forEach((report) => {
      const item = document.createElement("article");
      item.className = "admin-hub-item";
      const heading = document.createElement("b");
      heading.textContent = `${report.itemType === "category" ? "Category" : "Song"}: ${report.itemName || "Unknown item"}`;
      const message = document.createElement("p");
      message.textContent = `Why: ${report.reason || report.message || "No reason provided"}`;
      const accountLinks = document.createElement("div");
      accountLinks.className = "report-account-links";
      const accountShortcut = (label, id, email, className) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `report-account-link ${className}`;
        button.textContent = `${label}: ${email || "Unknown account"}`;
        button.disabled = !id;
        button.title = id
          ? `Open ${email || "this account"} in the Manager hub`
          : "This account is no longer available";
        button.onclick = () => openManagerForAccount(id, email);
        return button;
      };
      accountLinks.append(
        accountShortcut(
          "Reporter",
          report.reporterId,
          report.reporterEmail,
          "reporter-account-link",
        ),
        accountShortcut(
          "Content owner",
          report.reportedUserId,
          report.reportedUserEmail,
          "owner-account-link",
        ),
      );
      const meta = document.createElement("small");
      meta.className = "report-timestamp";
      meta.textContent = new Date(report.createdAt).toLocaleString();
      const actions = document.createElement("div");
      actions.className = "admin-report-actions";
      if (report.itemType === "song") {
        const removeSong = document.createElement("button");
        removeSong.type = "button";
        removeSong.className = "delete-reported-song";
        removeSong.textContent = "Delete Song";
        removeSong.onclick = () => deleteReportedSong(report, removeSong);
        actions.append(removeSong);
      }
      const remember = document.createElement("button");
      remember.type = "button";
      remember.textContent = report.remembered ? "★ Saved" : "☆ Remember";
      remember.onclick = async () => {
        const response = await apiFetch(`/api/reports/${report.id}/remember`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ remembered: !report.remembered }),
        });
        if (!response.ok) return handleLocked(response);
        await loadAdminHub();
      };
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "dismiss-report";
      dismiss.textContent = "🗑 Dismiss";
      dismiss.onclick = () => dismissReport(report);
      actions.append(remember, dismiss);
      item.append(heading, message, accountLinks, meta, actions);
      panel.append(item);
    });
  };
  appendReports(
    reports.filter(
      (report) =>
        report.queueType !== "free_user_active" && !report.remembered,
    ),
    activePanel,
    "No active reports.",
  );
  appendReports(
    reports.filter(
      (report) =>
        report.queueType !== "free_user_active" && report.remembered,
    ),
    savedPanel,
    "No saved reports yet.",
  );
}
function renderBannedUsers(bannedUsers) {
  const panel = $("#bansPanel");
  panel.innerHTML = "";
  if (!bannedUsers.length) {
    panel.innerHTML = '<p class="admin-hub-empty">No banned users.</p>';
    return;
  }
  bannedUsers.forEach((bannedUser) => {
    const item = document.createElement("article");
    item.className = "admin-hub-item banned-user-item";
    const details = document.createElement("span");
    const email = document.createElement("b");
    email.textContent = bannedUser.email;
    const reference = document.createElement("small");
    reference.className = "ban-reference";
    reference.textContent = bannedUser.banReference || "Banned account";
    const reason = document.createElement("small");
    reason.textContent = `Reason: ${bannedUser.banReason || "No reason recorded"}`;
    const timestamp = document.createElement("small");
    timestamp.textContent = bannedUser.bannedAt
      ? `Banned: ${new Date(bannedUser.bannedAt).toLocaleString()}`
      : "Ban time unavailable";
    details.append(email, reference, reason, timestamp);
    const unban = document.createElement("button");
    unban.type = "button";
    unban.textContent = "Unban";
    unban.onclick = async () => {
      if (!confirm(`Unban ${bannedUser.email}?`)) return;
      const response = await apiFetch(
        `/api/admin/users/${bannedUser.id}/unban`,
        { method: "POST" },
      );
      if (!response.ok) return handleLocked(response);
      await loadAdminHub();
    };
    item.append(details, unban);
    panel.append(item);
  });
}
function renderAdminBlockedUsers(blockedUsers) {
  const panel = $("#adminBlockedPanel");
  panel.innerHTML = "";
  if (!blockedUsers.length) {
    panel.innerHTML =
      '<p class="admin-hub-empty">No accounts are blocked from Admin access.</p>';
    return;
  }
  blockedUsers.forEach((blockedUser) => {
    const item = document.createElement("article");
    item.className = "admin-hub-item admin-access-block-item";
    const details = document.createElement("span");
    const email = document.createElement("b");
    email.textContent = blockedUser.email;
    const strikes = document.createElement("small");
    strikes.textContent =
      "Failed Admin codes: " + Number(blockedUser.failedAttempts || 0) + "/6";
    const status = document.createElement("small");
    status.className = blockedUser.isAdminBanned
      ? "admin-block-permanent"
      : "admin-block-temporary";
    status.textContent = blockedUser.isAdminBanned
      ? "Permanently banned from Admin access"
      : "Frozen until " + new Date(blockedUser.adminLockedUntil).toLocaleString();
    details.append(email, strikes, status);
    item.append(details);
    panel.append(item);
  });
}
function renderAdminAccessCodes(codes) {
  const panel = $("#adminCodesPanel");
  panel.innerHTML = "";
  if (!codes.length) {
    panel.innerHTML = '<p class="admin-hub-empty">No invite codes created yet.</p>';
    return;
  }
  codes.forEach((entry) => {
    const row = document.createElement("article");
    row.className = "admin-code-row";
    const code = document.createElement("b");
    code.className = "admin-code-value";
    code.textContent = entry.code;
    const status = document.createElement("span");
    status.className = `admin-code-status ${entry.status === "redeemed" ? "redeemed" : "active"}`;
    status.textContent =
      entry.status === "redeemed"
        ? `Redeemed by ${entry.redeemedByEmail || "unknown user"}`
        : "Active";
    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "revoke-admin-code";
    revoke.textContent = "🗑️ Revoke Code";
    revoke.onclick = async () => {
      if (!confirm(`Revoke invite code “${entry.code}”?`)) return;
      revoke.disabled = true;
      const response = await apiFetch(`/api/admin/access-codes/${entry.id}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        revoke.disabled = false;
        return handleLocked(response);
      }
      await loadAdminHub();
    };
    row.append(code, status, revoke);
    panel.append(row);
  });
}
async function handleAdminCodeSubmit(event) {
  event.preventDefault();
  if (user?.adminMode !== "master") return;
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  $("#adminCodeMessage").textContent = "Creating invite code…";
  try {
    const response = await apiFetch("/api/admin/access-codes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: $("#adminCodeInput").value }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#adminCodeMessage").textContent =
        result.error || "The invite code could not be created.";
      return;
    }
    event.currentTarget.reset();
    $("#adminCodeMessage").textContent = "Invite code created.";
    await loadAdminHub();
  } finally {
    submit.disabled = false;
  }
}

let premiumCodeRefreshTimer = null;
function renderPremiumCodes(codes) {
  clearTimeout(premiumCodeRefreshTimer);
  const panel = $("#premiumCodesPanel");
  panel.replaceChildren();
  if (!codes.length) {
    panel.innerHTML =
      '<p class="admin-hub-empty">No Premium codes created yet.</p>';
    return;
  }
  codes.forEach((entry) => {
    const row = document.createElement("article");
    row.className = "admin-code-row premium-code-row";
    const code = document.createElement("b");
    code.className = "admin-code-value";
    code.textContent = entry.code;
    const duration = document.createElement("span");
    duration.className = "premium-code-duration";
    duration.textContent = `${Number(entry.durationDays)} days`;
    const status = document.createElement("span");
    status.className = `admin-code-status ${entry.isUsed ? "redeemed" : "active"}`;
    if (entry.isUsed) {
      const days = Math.max(0, Number(entry.remainingDays || 0));
      const timeLeft = entry.expiresAt
        ? `${days} ${days === 1 ? "day" : "days"} left`
        : "expiry unavailable";
      status.textContent = `Redeemed by ${entry.claimedBy || "unknown user"} · ${timeLeft}`;
    } else status.textContent = "Unused";
    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "revoke-admin-code";
    revoke.textContent = "Revoke Code";
    revoke.onclick = async () => {
      if (!confirm(`Revoke Premium code “${entry.code}”?`)) return;
      revoke.disabled = true;
      const response = await apiFetch(`/api/admin/premium-codes/${entry.id}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        revoke.disabled = false;
        return handleLocked(response);
      }
      await loadAdminHub();
    };
    row.append(code, duration, status, revoke);
    panel.append(row);
  });
  const nextExpiry = codes
    .filter((entry) => entry.isUsed && Number(entry.expiresAt) > Date.now())
    .reduce(
      (nearest, entry) => Math.min(nearest, Number(entry.expiresAt)),
      Number.POSITIVE_INFINITY,
    );
  if (Number.isFinite(nextExpiry)) {
    const delay = Math.min(
      60 * 60 * 1000,
      Math.max(1000, nextExpiry - Date.now() + 1000),
    );
    premiumCodeRefreshTimer = setTimeout(() => {
      if (!$("#adminHubModal").hidden) loadAdminHub();
    }, delay);
  }
}

function renderAffiliateApplications(applications) {
  const panel = $("#affiliateApplicationsPanel");
  panel.replaceChildren();
  if (!applications.length) {
    panel.innerHTML =
      '<p class="admin-hub-empty">No pending affiliate applications.</p>';
    return;
  }
  applications.forEach((application) => {
    const row = document.createElement("article");
    row.className = "admin-hub-item affiliate-application-row";
    const details = document.createElement("div");
    const heading = document.createElement("b");
    heading.textContent = `${application.channelName} · ${application.channelType}`;
    const email = document.createElement("small");
    email.textContent = application.email;
    const requestedCode = document.createElement("strong");
    requestedCode.textContent = application.requestedCode
      ? `Requested coupon code: ${application.requestedCode}`
      : "Requested coupon code: legacy auto-generated code";
    const reason = document.createElement("p");
    reason.textContent = application.reason;
    details.append(heading, email, requestedCode, reason);
    const actions = document.createElement("div");
    actions.className = "affiliate-application-actions";
    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "approve-affiliate";
    approve.textContent = "Approve & Create Coupon Code";
    approve.onclick = async () => {
      approve.disabled = true;
      const response = await apiFetch("/api/admin/affiliate/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: application.userId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        approve.disabled = false;
        return alert(data.error || "The affiliate could not be approved.");
      }
      alert(`Affiliate approved. Stripe coupon code: ${data.affiliateCode}${data.paymentLinkWarning ? `\n\n${data.paymentLinkWarning}` : ""}`);
      await loadAdminHub();
    };
    const reject = document.createElement("button");
    reject.type = "button";
    reject.className = "reject-affiliate";
    reject.textContent = "Reject";
    reject.onclick = async () => {
      if (!confirm(`Reject ${application.email}'s affiliate application?`)) return;
      reject.disabled = true;
      const response = await apiFetch("/api/admin/affiliate/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: application.userId }),
      });
      if (!response.ok) {
        reject.disabled = false;
        return handleLocked(response);
      }
      await loadAdminHub();
    };
    actions.append(approve, reject);
    row.append(details, actions);
    panel.append(row);
  });
}

function renderApprovedAffiliates(affiliates) {
  const panel = $("#approvedAffiliatesPanel");
  panel.replaceChildren();
  if (!affiliates.length) {
    panel.textContent = "No approved affiliate codes.";
    return;
  }
  affiliates.forEach((affiliate) => {
    const row = document.createElement("article");
    row.className = "admin-hub-item affiliate-application-row";
    const details = document.createElement("div");
    const heading = document.createElement("b");
    heading.textContent = `${affiliate.channelName} · ${affiliate.channelType}`;
    const email = document.createElement("small");
    email.textContent = affiliate.email;
    const code = document.createElement("strong");
    code.textContent = `Code: ${affiliate.code || "Deactivated"} · Referrals: ${affiliate.referralCount}`;
    const earnings = document.createElement("small");
    const money = (ore = 0) => `${(ore / 100).toFixed(2)} DKK`;
    const ledger = affiliate.earnings;
    earnings.textContent = `Unpaid: ${money(ledger?.estimatedUnpaidOre)} · Paid: ${money(ledger?.paidOre)}`;
    details.append(heading, email, code, earnings);
    if (ledger?.adjustmentOre) {
      const warning = document.createElement("p");
      warning.textContent = `Refund after payout: ${money(ledger.adjustmentOre)} to reconcile manually.`;
      details.append(warning);
    }
    for (const entry of ledger?.entries || []) {
      const line = document.createElement("div");
      const approved = entry.approvedAmount === entry.commissionAmount;
      line.textContent = `${new Date(entry.createdAt).toLocaleDateString()} · ${entry.sessionId.slice(-12)} · ${entry.paidAmount ? `Paid ${money(entry.paidAmount)} · Ref: ${entry.paymentReference}` : !entry.commissionAmount ? "Refunded" : `${money(entry.commissionAmount)} · ${approved ? "Approved, unpaid" : "Needs review"}`}`;
      details.append(line);
      if (!ledger.manualReview || entry.paidAmount || !entry.commissionAmount) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = approved ? "Record manual payment" : "Approve commission";
      line.append(" ", button);
      button.onclick = async () => {
        const reference = approved ? prompt(`Only record this after paying ${money(entry.commissionAmount)} outside D50. Enter the payment reference:`)?.trim() : "";
        if (approved && !reference) return;
        button.disabled = true;
        try {
          const response = await apiFetch("/api/admin/affiliate/commission", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: approved ? "paid" : "approve", sessionId: entry.sessionId, amount: entry.commissionAmount, reference }),
          });
          if (!response.ok) alert((await response.json()).error || "Could not save commission.");
          await loadAdminHub();
        } catch {
          alert("Could not confirm the change. Refresh before trying again.");
        } finally {
          button.disabled = false;
        }
      };
    }
    const actions = document.createElement("div");
    actions.className = "affiliate-application-actions";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "reject-affiliate";
    remove.textContent = "Delete code & reset count";
    remove.hidden = !affiliate.code;
    remove.onclick = async () => {
      if (!confirm(`Deactivate ${affiliate.code} for ${affiliate.email} and reset ${affiliate.referralCount} referrals to 0? This cannot be undone.`)) return;
      remove.disabled = true;
      try {
        const response = await apiFetch("/api/admin/affiliate/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userId: affiliate.userId }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          alert(data.error || "Could not remove the affiliate code.");
          return;
        }
        await loadAdminHub();
      } catch (error) {
        alert("Could not remove the affiliate code. Please try again.");
      } finally {
        remove.disabled = false;
      }
    };
    actions.append(remove);
    row.append(details, actions);
    panel.append(row);
  });
}

async function handlePremiumCodeSubmit(event) {
  event.preventDefault();
  if (user?.adminMode !== "master") return;
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  $("#premiumCodeMessage").textContent = "Creating Premium code…";
  try {
    const response = await apiFetch("/api/admin/create-premium-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: $("#premiumCodeInput").value,
        durationDays: Number($("#premiumCodeDuration").value),
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#premiumCodeMessage").textContent =
        result.error || "The Premium code could not be created.";
      return;
    }
    event.currentTarget.reset();
    $("#premiumCodeDuration").value = "30";
    $("#premiumCodeMessage").textContent = "Premium code created.";
    await loadAdminHub();
  } finally {
    submit.disabled = false;
  }
}
async function handleBanAccountSubmit(event) {
  event.preventDefault();
  if (user?.adminMode !== "master") return;
  const submit = event.currentTarget.querySelector('button[type="submit"], button:not([type])');
  submit.disabled = true;
  $("#banAccountMessage").textContent = "Saving ban…";
  try {
    const response = await apiFetch("/api/admin/users/ban", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: banAccountTarget?.id || "",
        email: banAccountTarget?.email || $("#banAccountEmail").value,
        banReference: $("#banAccountReference").value,
        banReason: $("#banAccountReason").value,
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#banAccountMessage").textContent = result.error || "The account could not be banned.";
      return;
    }
    const filteredAccountWasBanned =
      managerAccountFilter?.id && managerAccountFilter.id === result.id;
    $("#banAccountModal").hidden = true;
    banAccountTarget = null;
    if (filteredAccountWasBanned) {
      managerAccountFilter.banned = true;
      managerAccountFilter.banReference = result.banReference;
      managerAccountFilter.banReason = result.banReason;
      renderManagerAccountFilter();
      await load();
    } else if (!$("#adminHubModal").hidden) await loadAdminHub();
    else {
      $("#adminHubModal").hidden = false;
      await loadAdminHub();
    }
  } finally {
    submit.disabled = false;
  }
}
function renderAdminEarnings(data, error) {
  const panel = $("#adminEarningsPanel");
  if (!panel) return;
  panel.replaceChildren();
  if (error) {
    panel.textContent = error;
    return;
  }
  const rows = Object.entries(data?.totals || {});
  const heading = document.createElement("p");
  heading.textContent = `${data?.testMode ? "TEST MODE · " : ""}Gross paid checkouts before refunds and Stripe fees · updated ${new Date(data.updatedAt).toLocaleString()}`;
  panel.append(heading);
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.textContent = "No paid D50 Payment Link checkouts found.";
    panel.append(empty);
  }
  for (const [currency, totals] of rows) {
    const money = (cents) => new Intl.NumberFormat(undefined, {
      style: "currency", currency,
    }).format(cents / 100);
    const line = document.createElement("p");
    line.textContent = `${currency}: All time ${money(totals.allTime)} · Last 30 days ${money(totals.last30Days)} · ${totals.payments} payments (Premium ${money(totals.personal)}, extra slots ${money(totals.extraSlots)})`;
    panel.append(line);
  }
}
async function renderCreatorPoolAdmin() {
  const panel = $("#creatorPoolPanel");
  if (!panel || user?.adminMode !== "master") return;
  panel.replaceChildren();
  const help = document.createElement("p");
  help.textContent = "Set a funded budget in DKK for a completed UTC month. Only published AI-declared tracks with rights confirmation count. Preview before publishing. No funds are transferred.";
  const month = document.createElement("input");
  month.type = "month";
  const last = new Date(); last.setUTCDate(1); last.setUTCMonth(last.getUTCMonth()-1);
  month.value = last.toISOString().slice(0,7); month.max = month.value;
  month.setAttribute("aria-label","Revenue month");
  const amount = document.createElement("input");
  amount.type = "number"; amount.min = "0.01"; amount.step = "0.01";
  amount.placeholder = "Pool budget in DKK"; amount.setAttribute("aria-label","Pool budget in DKK");
  const preview = document.createElement("button"); preview.type = "button"; preview.textContent = "Preview distribution";
  const result = document.createElement("div");
  const history = document.createElement("div");
  panel.append(help,month,amount,preview,result,history);
  const post = async (path,body) => {
    const response = await apiFetch("/api/admin/creator-pools/" + path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not save.");
    return data;
  };
  preview.onclick = async () => {
    result.replaceChildren(); preview.disabled = true;
    const budgetOre = Math.round(Number(amount.value)*100);
    const config = {month:month.value,budgetOre};
    try {
      const data = await post("preview",config);
      if (!data.awards.length) { result.textContent = "No eligible streams."; return; }
      for (const award of data.awards) {
        const line = document.createElement("p"); line.textContent = `${award.name} · ${award.streams} streams · ${creatorMoney(award.amountOre)}`; result.append(line);
      }
      const publish = document.createElement("button"); publish.type="button"; publish.textContent = `Publish ${creatorMoney(budgetOre)} for ${config.month}`;
      publish.onclick = async () => {
        if (!confirm("Publish this fixed distribution? Confirm the budget is funded and rights, refunds, taxes and fraud have been reviewed.")) return;
        publish.disabled = true;
        try { await post("publish",{...config,fingerprint:data.fingerprint}); await renderCreatorPoolAdmin(); }
        catch(error) { alert(error.message); publish.disabled=false; }
      };
      result.append(publish);
    } catch(error) { result.textContent=error.message; }
    finally { preview.disabled=false; }
  };
  month.onchange = amount.oninput = () => result.replaceChildren();
  try {
    const response = await apiFetch("/api/admin/creator-pools",{cache:"no-store"});
    const data = await response.json();
    if (user?.adminMode !== "master") return;
    if (!response.ok) throw new Error(data.error);
    history.textContent = data.length ? "" : "No published pools yet.";
    for (const award of data) {
      const row = document.createElement("div"); row.className="admin-hub-item";
      const label = document.createElement("p");
      label.textContent = `${award.month} · ${award.name} (${award.email}) · ${creatorMoney(award.amount_ore)} · ${award.paid_at ? "Paid · " + award.payment_reference : award.approved_at ? "Approved" : "Pending review"}`;
      row.append(label);
      if (!award.paid_at && award.amount_ore > 0 && (award.eligible || award.approved_at)) {
        const button = document.createElement("button"); button.type="button";
        button.textContent = award.approved_at ? "Record manual payment" : "Approve award";
        button.onclick = async () => {
          const reference = award.approved_at ? prompt("Only record after paying outside D50. Payment reference:")?.trim() : "";
          if (award.approved_at && !reference) return;
          button.disabled=true;
          try { await post("decision",{month:award.month,creatorId:award.creator_id,amountOre:award.amount_ore,action:award.approved_at?"paid":"approve",reference}); await renderCreatorPoolAdmin(); }
          catch(error) { alert(error.message); button.disabled=false; }
        };
        row.append(button);
      }
      history.append(row);
    }
  } catch(error) { history.textContent=error.message || "Could not load awards."; }
}
async function renderArtistVerification(){
  const panel=$("#artistVerificationPanel");if(!panel)return;panel.replaceChildren();
  try{
    const data=await musicApi("/api/admin/artist-verification");
    if(user?.adminMode!=="master")return;
    if(!data.length)panel.textContent="No artist profiles.";
    for(const artist of data){
      const row=document.createElement("div");row.className="admin-hub-item";const label=document.createElement("p");
      label.textContent=`${artist.name} · ${artist.email} · ${artist.verified?"Verified":"Unverified"} ${artist.reason||""}`;
      const button=document.createElement("button");button.type="button";button.textContent=artist.verified?"Remove verification":"Verify artist";button.disabled=artist.banned;
      button.onclick=async()=>{
        const reason=prompt(artist.verified?"Reason for removing badge":"Confirm you have reviewed the artist identity and record the reason:");
        if(!reason?.trim())return;button.disabled=true;
        try{await musicApi("/api/admin/artist-verification/"+encodeURIComponent(artist.id),"POST",{verified:!artist.verified,reason});await renderArtistVerification();await load();}
        catch(error){alert(error.message);button.disabled=false;}
      };row.append(label,button);panel.append(row);
    }
  }catch(error){panel.textContent=error.message;}
}
async function renderPrivacyRequests() {
  const panel=$("#privacyRequestsPanel");
  if (!panel) return;
  panel.replaceChildren();
  try {
    const response=await apiFetch("/api/admin/privacy/requests",{cache:"no-store"});
    const data=await response.json();
    if (!response.ok) throw new Error(data.error || "Requests unavailable.");
    if (user?.adminMode !== "master") return;
    for (const item of data) {
      const row=document.createElement("div"); row.className="admin-hub-item";
      const label=document.createElement("p"); label.textContent=`${item.email} · ${item.status} · ${new Date(item.createdAt).toLocaleString()} ${item.decision || ""}`; row.append(label);
      if (item.status==="pending") for (const status of ["completed","declined"]) {
        const button=document.createElement("button"); button.type="button"; button.textContent=status==="completed"?"Record completed deletion":"Record refusal";
        button.onclick=async()=>{
          const decision=prompt(status==="completed"?"Only mark completed after actually handling deletion, storage, backups and lawful retention. Record what was done:":"Explain why the request cannot be granted:");
          if (!decision?.trim()) return;
          button.disabled=true;
          try {
            const result=await apiFetch("/api/admin/privacy/requests/"+encodeURIComponent(item.id),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({status,decision})});
            if (!result.ok) throw new Error((await result.json()).error || "Could not save.");
            await renderPrivacyRequests();
          } catch(error){alert(error.message);button.disabled=false;}
        };
        row.append(button);
      }
      panel.append(row);
    }
    if (!data.length) panel.textContent="No deletion requests.";
  } catch(error){panel.textContent=error.message;}
}
$("#privacyControls").onclick=async()=>{
  if (!user) return;
  $("#privacyPanel").hidden=false;
  $("#privacyStatus").textContent="";
  const response=await apiFetch("/api/privacy/requests",{cache:"no-store"});
  if (!user) return;
  if (response.ok) {
    const data=await response.json();
    $("#privacyStatus").textContent=data.map(item=>`${new Date(item.createdAt).toLocaleDateString()} · ${item.status} ${item.decision || ""}`).join(" / ");
  }
  const notices=$("#privacyNoticeStatus");
  notices.replaceChildren();
  try {
    const res=await apiFetch("/api/privacy/my-notices",{cache:"no-store"});
    if (!res.ok || !user) return;
    for (const item of await res.json()) {
      const line=document.createElement("p");
      line.textContent=`${item.itemName || "Reported content"} · ${item.decision ? item.decision.outcome + ": " + item.decision.reason : "Awaiting review"}`;
      notices.append(line);
    }
  } catch {}
};
$("#privacyExport").onclick=async()=>{
  try{
    const response=await apiFetch("/api/privacy/export",{cache:"no-store"});
    if (!response.ok) throw new Error("Could not download data.");
    const url=URL.createObjectURL(await response.blob()), link=document.createElement("a");link.href=url;link.download="d50-account-data.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){$("#privacyStatus").textContent=error.message;}
};
$("#privacyDelete").onclick=async()=>{
  if (prompt("Request manual account deletion? Type DELETE MY ACCOUNT to confirm.")!=="DELETE MY ACCOUNT") return;
  try{
    const response=await apiFetch("/api/privacy/delete-request",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmation:"DELETE MY ACCOUNT"})});
    const data=await response.json();
    $("#privacyStatus").textContent=response.ok?"Request submitted. Your account is not deleted yet.":data.error || "Request failed.";
  }catch(error){$("#privacyStatus").textContent=error.message;}
};
$("#privacyClose").onclick=()=>{$("#privacyPanel").hidden=true;};
async function loadAdminHub() {
  if (user?.adminMode !== "master") return;
  $("#adminHubMessage").textContent = "Loading…";
  const [reportsResponse, bansResponse, codesResponse, premiumCodesResponse, affiliateResponse, earningsResponse, approvedResponse] = await Promise.all([
    apiFetch("/api/reports", { cache: "no-store" }),
    apiFetch("/api/admin/reports-bans", { cache: "no-store" }),
    apiFetch("/api/admin/access-codes", { cache: "no-store" }),
    apiFetch("/api/admin/premium-codes", { cache: "no-store" }),
    apiFetch("/api/admin/affiliate/applications", { cache: "no-store" }),
    apiFetch("/api/admin/earnings", { cache: "no-store" }),
    apiFetch("/api/admin/affiliate/approved", { cache: "no-store" }),
  ]);
  const [reports, bansData, codes, premiumCodes, affiliateApplications, earnings, approvedAffiliates] = await Promise.all([
    reportsResponse.json().catch(() => []),
    bansResponse.json().catch(() => ({})),
    codesResponse.json().catch(() => []),
    premiumCodesResponse.json().catch(() => []),
    affiliateResponse.json().catch(() => []),
    earningsResponse.json().catch(() => ({})),
    approvedResponse.json().catch(() => []),
  ]);
  if (user?.adminMode !== "master" || !$("#adminHubModal")) return;
  if (
    !reportsResponse.ok ||
    !bansResponse.ok ||
    !codesResponse.ok ||
    !premiumCodesResponse.ok
    || !affiliateResponse.ok || !approvedResponse.ok
  ) {
    $("#adminHubMessage").textContent =
      bansData.error || "Admin data could not be loaded.";
    return;
  }
  renderAdminReports(Array.isArray(reports) ? reports : []);
  renderBannedUsers(bansData.bannedUsers || []);
  renderAdminBlockedUsers(bansData.adminBlockedUsers || []);
  renderAdminAccessCodes(Array.isArray(codes) ? codes : []);
  renderPremiumCodes(Array.isArray(premiumCodes) ? premiumCodes : []);
  renderAffiliateApplications(
    Array.isArray(affiliateApplications) ? affiliateApplications : [],
  );
  renderApprovedAffiliates(Array.isArray(approvedAffiliates) ? approvedAffiliates : []);
  renderAdminEarnings(earnings, earningsResponse.ok ? "" : earnings.error || "Earnings could not be loaded.");
  renderCreatorPoolAdmin();
  renderPrivacyRequests();
  renderArtistVerification();
  if (managerAccountFilter?.id) {
    const selectedBan = (bansData.bannedUsers || []).find(
      (account) => account.id === managerAccountFilter.id,
    );
    managerAccountFilter.banned = Boolean(selectedBan);
    managerAccountFilter.banReference = selectedBan?.banReference || null;
    managerAccountFilter.banReason = selectedBan?.banReason || null;
    managerAccountFilter.checkingBanStatus = false;
    renderManagerAccountFilter();
  }
  $("#adminHubMessage").textContent = "";
}
$("#adminHubButton").onclick = async () => {
  if (user?.adminMode !== "master") return;
  if (!(await ensureAdminUi())) return;
  $("#adminHubModal").hidden = false;
  await loadAdminHub();
};
function updateFreeUploadsCount() {
  const count = document.getElementById("recoveryReviewCount");
  if (count) count.textContent = String(pendingUploads.length);
}
function startPendingPreview(track) {
  const previewAudio = $("#pendingPreviewAudio");
  if (!previewAudio) return Promise.reject(new Error("Preview player unavailable"));
  previewAudio.pause();
  previewAudio.src = track.url;
  pendingPreviewId = track.id;
  renderPendingUploads();
  return previewAudio.play();
}

function stopPendingPreview() {
  const previewAudio = $("#pendingPreviewAudio");
  if (previewAudio) previewAudio.pause();
  pendingPreviewId = null;
  const modal = $("#freeUploadsModal");
  if (modal && !modal.hidden) renderPendingUploads();
}
function renderPendingUploads() {
  const list = $("#freeUploadsList");
  if (!list) return;
  list.innerHTML = "";
  if (!pendingUploads.length) {
    const empty = document.createElement("p");
    empty.className = "free-uploads-empty";
    empty.textContent = "No free uploads are waiting for approval.";
    list.append(empty);
    return;
  }
  pendingUploads.forEach((track) => {
    const row = document.createElement("article");
    row.className = "free-upload-row";
    const artwork = document.createElement("div");
    artwork.className = "free-upload-artwork";
    if (track.coverUrl) {
      const image = document.createElement("img");
      image.src = track.coverUrl;
      image.alt = "";
      artwork.append(image);
    } else {
      artwork.textContent = "◎";
    }
    const details = document.createElement("div");
    details.className = "free-upload-details";
    const titleLine = document.createElement("div");
    titleLine.className = "free-upload-title-line";
    const title = document.createElement("b");
    title.textContent = track.title || "Untitled track";
    const duration = document.createElement("span");
    duration.className = "free-upload-duration";
    const storedDuration = Number(track.duration);
    duration.textContent =
      Number.isFinite(storedDuration) && storedDuration > 0
        ? fmt(storedDuration)
        : "–:––";
    duration.setAttribute(
      "aria-label",
      Number.isFinite(storedDuration) && storedDuration > 0
        ? `Duration ${fmt(storedDuration)}`
        : "Track duration unavailable",
    );
    titleLine.append(title, duration);
    const accountLine = document.createElement("div");
    accountLine.className = "free-upload-account-line";
    const email = document.createElement("span");
    email.textContent = track.ownerEmail || "Unknown free account";
    const accountBadge = document.createElement("button");
    accountBadge.type = "button";
    accountBadge.className = "pending-account-badge";
    accountBadge.textContent = "A";
    accountBadge.title = `Inspect ${track.ownerEmail || "this uploader"}`;
    accountBadge.setAttribute("aria-label", accountBadge.title);
    accountBadge.disabled = !track.ownerId;
    accountBadge.onclick = () =>
      openManagerForAccount(track.ownerId, track.ownerEmail);
    accountLine.append(email, accountBadge);
    const submitted = document.createElement("small");
    submitted.textContent = `Submitted ${new Date(track.createdAt).toLocaleString()}`;
    details.append(titleLine, accountLine, submitted);
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "pending-preview-button";
    preview.textContent = pendingPreviewId === track.id ? "⏸ Stop" : "▶ Preview";
    preview.onclick = async () => {
      if (pendingPreviewId === track.id) return stopPendingPreview();
      try {
        await startPendingPreview(track);
      } catch {
        stopPendingPreview();
        $("#freeUploadsMessage").textContent = "Preview could not be played.";
      }
    };
    const actions = document.createElement("div");
    actions.className = "free-upload-actions";
    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "approve-upload-button";
    approve.textContent = "✔ Approve";
    approve.onclick = async () => {
      approve.disabled = true;
      $("#freeUploadsMessage").textContent = `Approving ${track.title}…`;
      const response = await apiFetch(
        `/api/admin/pending-uploads/${track.id}/approve`,
        { method: "PATCH" },
      );
      if (!response.ok) {
        approve.disabled = false;
        return handleLocked(response);
      }
      if (pendingPreviewId === track.id) stopPendingPreview();
      if ($("#freeUploadsMessage"))
        $("#freeUploadsMessage").textContent = `${track.title} is now published.`;
      await Promise.all([syncPendingUploads(true), load()]);
    };
    const deny = document.createElement("button");
    deny.type = "button";
    deny.className = "deny-upload-button";
    deny.textContent = "✖ Deny";
    deny.onclick = async () => {
      if (!confirm(`Deny and permanently remove ${track.title}?`)) return;
      deny.disabled = true;
      const response = await apiFetch(
        `/api/admin/pending-uploads/${track.id}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        deny.disabled = false;
        return handleLocked(response);
      }
      if (pendingPreviewId === track.id) stopPendingPreview();
      if ($("#freeUploadsMessage"))
        $("#freeUploadsMessage").textContent = `${track.title} was denied.`;
      await syncPendingUploads(true);
    };
    actions.append(approve, deny);
    row.append(artwork, details, preview, actions);
    list.append(row);
  });
}
async function syncPendingUploads(renderOpenModal = false) {
  if (user?.adminMode !== "master" || pendingUploadsLoading) return;
  pendingUploadsLoading = true;
  try {
    const response = await apiFetch("/api/admin/pending-uploads", {
      cache: "no-store",
    });
    if (!response.ok) return;
    const data = await response.json().catch(() => []);
    pendingUploads = Array.isArray(data) ? data : [];
    updateFreeUploadsCount();
    const modal = $("#freeUploadsModal");
    if (modal && (renderOpenModal || !modal.hidden))
      renderPendingUploads();
  } finally {
    pendingUploadsLoading = false;
  }
}
async function openRecoveryReview() {
  if (user?.adminMode !== "master") return;
  if (!(await ensureAdminUi())) return;
  $("#freeUploadsModal").hidden = false;
  $("#freeUploadsMessage").textContent = "Loading older and recovered tracks…";
  await syncPendingUploads(true);
  if ($("#freeUploadsMessage")) $("#freeUploadsMessage").textContent = "";
}
function handlePendingPreviewEnded() {
  stopPendingPreview();
}
function renderPartnerDetails() {
  $("#affiliatePartnerCode").textContent = user?.affiliateCode || "";
  $("#affiliatePartnerCount").textContent = Number(user?.referralCount || 0).toLocaleString();
  $("#affiliatePartnerEarnings").textContent = "Loading…";
  apiFetch("/api/affiliate/earnings", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) throw new Error("Could not load commissions");
      const data = await response.json();
      if (!$("#affiliatePartnerModal").hidden)
        $("#affiliatePartnerEarnings").textContent = `${(data.estimatedUnpaidOre / 100).toFixed(2)} DKK`;
    })
    .catch(() => {
      if (!$("#affiliatePartnerModal").hidden)
        $("#affiliatePartnerEarnings").textContent = "Unavailable";
    });
}
function showPartnerDetails() {
  if (!user?.isAffiliate || !user.affiliateCode) return;
  hideModals();
  renderPartnerDetails();
  $("#affiliateCopyCode").textContent = "Copy code";
  $("#affiliatePartnerModal").hidden = false;
}
$("#affiliateCopyCode").onclick = () => {
  if (user?.affiliateCode) copyGroupToken(user.affiliateCode, $("#affiliateCopyCode"));
};
async function openAffiliateApplication() {
  if (!user) return showAccountGate();
  try {
    const response = await apiFetch("/api/auth/me", { cache: "no-store" });
    if (response.ok) {
      user = await response.json();
      updateProfile();
    }
  } catch {
    // The latest known status remains visible during a connection failure.
  }
  if (user.isAffiliate) {
    return showPartnerDetails();
  }
  const application = user.affiliateApplication || {};
  if (application.hasApplied && application.status === "pending") {
    alert("Your affiliate application is pending Master Admin review.");
    return;
  }
  hideModals();
  $("#affiliateChannelName").value = application.channelName || "";
  $("#affiliateChannelType").value = application.channelType || "";
  $("#affiliateRequestedCode").value = application.requestedCode || "";
  $("#affiliateReason").value = application.reason || "";
  $("#affiliateApplicationMessage").textContent =
    application.status === "rejected" || application.status === "revoked"
      ? "You can submit a new application for the partner program."
      : "";
  $("#affiliateApplicationModal").hidden = false;
  $("#affiliateChannelName").focus();
}
$("#affiliateApplyButton").onclick = openAffiliateApplication;
$("#affiliateApplicationForm").onsubmit = async (event) => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  $("#affiliateApplicationMessage").textContent = "Submitting application…";
  try {
    const response = await apiFetch("/api/affiliate/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelName: $("#affiliateChannelName").value,
        channelType: $("#affiliateChannelType").value,
        requestedCode: $("#affiliateRequestedCode").value,
        reason: $("#affiliateReason").value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#affiliateApplicationMessage").textContent =
        data.error || "The application could not be submitted.";
      return;
    }
    user = data;
    $("#affiliateApplicationModal").hidden = true;
    updateProfile();
    alert("Your affiliate application was submitted for review.");
  } finally {
    submit.disabled = false;
  }
};
let reportModeActive = false;
let reportSelectionLocked = false;
function startReportMode() {
  if (reportModeActive) return finishReportMode();
  hideModals();
  finishBoostMode();
  reportModeActive = true;
  reportSelectionLocked = false;
  document.body.classList.add("report-mode-active");
  $("#reportModeBadge").hidden = false;
  $("#reportContentButton").textContent = "Cancel report";
}
function openReportForSong(songId) {
  if (!reportModeActive || reportSelectionLocked) return;
  reportSelectionLocked = true;
  reportModeActive = false;
  document.body.classList.remove("report-mode-active");
  $("#reportModeBadge").hidden = true;
  $("#reportContentButton").textContent = "Report";
  const select = $("#reportSongSelect");
  select.replaceChildren(new Option("Select a song…", ""));
  [...new Map([...songs, ...creatorTracks, ...discoveryTracks.values(), ...musicTrackCache.values()].map(song => [song.id, song])).values()]
    .sort((left, right) => String(left.title).localeCompare(String(right.title)))
    .forEach((song) =>
      select.append(new Option(song.title || "Untitled track", song.id)),
    );
  select.value = songId;
  $("#reportReasonInput").value = "";
  $("#reportContentLocation").textContent =
    `Content location: ${queueSongById(songId)?.url || songId}`;
  $("#reportNoticeEmail").value = user?.email || "";
  $("#reportElectronicSignature").value = "";
  $("#reportUserDeclaration").checked = false;
  $("#reportSubmitMessage").textContent = "";
  $("#sendReportButton").disabled = true;
  $("#reportSubmitModal").hidden = false;
  $("#reportReasonInput").focus();
}
function finishReportMode() {
  reportModeActive = false;
  reportSelectionLocked = false;
  document.body.classList.remove("report-mode-active");
  $("#reportContentButton").textContent = "Report";
  const badge = $("#reportModeBadge");
  if (badge) badge.hidden = true;
  $("#reportSubmitModal").hidden = true;
  $("#reportConfirmationModal").hidden = true;
}
function updateReportSubmitState() {
  const hasSong = Boolean($("#reportSongSelect").value);
  const hasReason = Boolean($("#reportReasonInput").value.trim());
  const email = $("#reportNoticeEmail");
  const name = $("#reportElectronicSignature");
  $("#sendReportButton").disabled = !hasSong || !hasReason ||
    !email.checkValidity() || !email.value.trim() ||
    !name.checkValidity() || !name.value.trim() ||
    !$("#reportUserDeclaration").checked;
}
$("#reportSongSelect").addEventListener("change", () => {
  const songId = $("#reportSongSelect").value;
  $("#reportContentLocation").textContent = songId
    ? `Content location: ${queueSongById(songId)?.url || songId}`
    : "";
  updateReportSubmitState();
});
$("#reportReasonInput").addEventListener("input", updateReportSubmitState);
$("#reportNoticeEmail").addEventListener("input", updateReportSubmitState);
$("#reportElectronicSignature").addEventListener("input", updateReportSubmitState);
$("#reportUserDeclaration").addEventListener("change", updateReportSubmitState);
$("#reportSubmitForm").onsubmit = async (event) => {
  event.preventDefault();
  const itemId = $("#reportSongSelect").value;
  const reason = cleanText($("#reportReasonInput").value, 500);
  const noticeEmail = $("#reportNoticeEmail").value.trim();
  const electronicSignature = cleanText($("#reportElectronicSignature").value, 120);
  const userDeclaration = $("#reportUserDeclaration").checked;
  if (!itemId || !reason || !noticeEmail || !$("#reportNoticeEmail").checkValidity() ||
      electronicSignature.length < 2 || !userDeclaration) {
    updateReportSubmitState();
    $("#reportSubmitMessage").textContent = "Complete the song, reason, email, name and declaration before sending.";
    return;
  }
  const button = $("#sendReportButton");
  button.disabled = true;
  $("#reportSubmitMessage").textContent = "Sending report…";
  try {
    const response = await apiFetch("/api/reports/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, reason, noticeEmail, electronicSignature, userDeclaration }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#reportSubmitMessage").textContent =
        data.error || "The report could not be submitted.";
      updateReportSubmitState();
      return;
    }
    $("#reportSubmitModal").hidden = true;
    $("#reportConfirmationText").textContent =
      `You reported the song “${data.itemName || "Selected song"}”. It is now visible to the Master Admin.`;
    $("#reportConfirmationModal").hidden = false;
    $("#reportConfirmationDone").focus();
  } catch {
    $("#reportSubmitMessage").textContent =
      "The report could not be sent. Your music will keep playing.";
    updateReportSubmitState();
  }
};
$("#reportContentButton").onclick = startReportMode;
document.addEventListener("click", (event) => {
  if (!reportModeActive) return;
  const target = event.target.closest('[data-report-id][data-report-type="song"]');
  if (!target || event.target.closest(".modal, #reportModeBadge")) return;
  // A user can still press a song's Play control while report mode is on.
  // Exit report mode and allow the original playback handler to run.
  if (event.target.closest("button, select, option, input, a")) {
    finishReportMode();
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  openReportForSong(target.dataset.reportId);
}, true);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && reportModeActive) finishReportMode();
});
$("#cancelReportMode").onclick = finishReportMode;
$("#reportConfirmationClose").onclick = finishReportMode;
$("#reportConfirmationDone").onclick = finishReportMode;
function finishBoostMode() {
  adminBoostMode = null;
  document.body.classList.remove("boost-mode-active", "gold", "silver");
  $("#boostModeBadge").hidden = true;
  $("#goldBoostButton").classList.remove("active");
  $("#silverBoostButton").classList.remove("active");
}
function startBoostMode(tier) {
  if (user?.adminMode !== "master") return;
  if (adminBoostMode === tier) return finishBoostMode();
  finishReportMode();
  adminBoostMode = tier;
  document.body.classList.add("boost-mode-active", tier);
  $("#boostModeBadge").hidden = false;
  $("#boostModeText").textContent =
    `Click any song or category to toggle its ${tier === "gold" ? "Gold" : "Silver"} Boost…`;
  $("#goldBoostButton").classList.toggle("active", tier === "gold");
  $("#silverBoostButton").classList.toggle("active", tier === "silver");
}
async function toggleAdminBoost(target) {
  const payload = {
    itemType: target.dataset.reportType,
    itemId: target.dataset.reportId,
    tier: adminBoostMode,
  };
  const response = await apiFetch("/api/admin/boost", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) return handleLocked(response);
  const updated = await response.json();
  const collection = payload.itemType === "song" ? songs : categories;
  const index = collection.findIndex((item) => item.id === updated.id);
  if (index >= 0) collection[index] = updated;
  render();
}
$("#goldBoostButton").onclick = () => startBoostMode("gold");
$("#silverBoostButton").onclick = () => startBoostMode("silver");
$("#cancelBoostMode").onclick = finishBoostMode;
document.addEventListener(
  "click",
  (event) => {
    if (!adminBoostMode || user?.adminMode !== "master") return;
    const target = event.target.closest("[data-report-id]");
    if (!target || event.target.closest("#adminBoostTools, #boostModeBadge"))
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    toggleAdminBoost(target);
  },
  true,
);
async function handleLocked(response) {
  const data = await response.json().catch(() => ({}));
  if (data.code === "FREE_LIMIT") return showPremium(true);
  if (data.code === "PREMIUM_REQUIRED") return showPremium();
  if (data.code === "PAID_REQUIRED") return showPremium(true);
  if (data.code === "MANAGEMENT_REQUIRED") {
    if (user?.adminMode === "free")
      return alert("Free Admin Mode does not include management controls.");
    return showPremium();
  }
  alert(data.error || "That action could not be completed.");
}
const headerArtistAvatar = $("#headerArtistAvatar");
headerArtistAvatar.onload = () => { headerArtistAvatar.hidden = !user?.creatorProfile?.imageUrl; };
headerArtistAvatar.onerror = () => { headerArtistAvatar.hidden = true; };
function updateHeaderArtistProfile() {
  const button = $("#headerAccountIcon");
  const label = user ? "My artist profile" : "Log in or create account";
  button.setAttribute("aria-label", label);
  button.title = label;
  const imageUrl = user?.creatorProfile?.imageUrl;
  if (!imageUrl) {
    headerArtistAvatar.hidden = true;
    headerArtistAvatar.removeAttribute("src");
  } else if (headerArtistAvatar.getAttribute("src") !== imageUrl) {
    headerArtistAvatar.hidden = true;
    headerArtistAvatar.src = imageUrl;
  }
}
function updateProfile() {
  if (!user) return;
  if (user.adminMode !== "master") {managerAccountFilter = null;if(adminCatalog.length){adminCatalog=[];adminCatalogRequest++;adminCatalogHasMore=false;renderUploadedSongsManager();}}
  $("#profileEmail").textContent = user.email;
  $("#notificationButton").hidden=false;
  $("#privacyControls").hidden = false;
  $("#accessBadge").textContent =
    user.adminMode === "master"
      ? "◆ Master Admin"
      : user.adminMode === "free"
        ? "◇ Free Admin"
        : user.paid
          ? "✦ Premium active"
          : user.trialActive
            ? "✦ Premium trial"
            : "Free account";
  $("#trialTimer").textContent =
    user.adminMode === "master"
      ? "All controls unlocked"
      : user.adminMode === "free"
        ? "Unlimited playback and likes"
        : user.paid
          ? `Premium pass · ${Math.max(0, Number(user.premiumDaysRemaining || 0))} days left · no renewal`
          : user.trialActive
            ? `${user.daysLeft} day${user.daysLeft === 1 ? "" : "s"} left in trial`
            : `${Math.max(0, user.freeListenLimit - user.listenCount)} of ${user.freeListenLimit} free listens left`;
  $("#topAccess").textContent =
    user.adminMode === "master"
      ? "◆ Master Admin"
      : user.adminMode === "free"
        ? "◇ Free Admin"
        : user.paid
          ? `Premium · ${Math.max(0, Number(user.premiumDaysRemaining || 0))}d`
          : user.trialActive
            ? `✦ Trial · ${user.daysLeft}d`
            : `Free · ${Math.max(0, user.freeListenLimit - user.listenCount)}/${user.freeListenLimit}`;
  $("#uploadNavButton").hidden = false;
  $("#createCategory").hidden = !user.canCreateCategories;
  $(".upload-categories").hidden = !user.canManage;
  $("#form").hidden = Boolean(user.banned);
  $("#bannedUploadNotice").hidden = !user.banned;
  $("#freeUploadNotice").hidden = Boolean(
    user.canManage || user.banned,
  );
  renderFreeUploadCapacity();
  $("#playerLike").hidden = !user.premium;
  $("#accountAction").textContent = "Log out";
  $("#accountAction").hidden = false;
  $("#manageGroupSubscription").hidden = false;
  $("#mobileGroupSubscription").hidden = false;
  $("#headerUpgrade").hidden = user.premium;
  $("#cancelSubscriptionButton").hidden = true;
  $("#adminHubButton").hidden = user.adminMode !== "master";
  if (user.adminMode !== "master") {
    pendingUploads = [];
    updateFreeUploadsCount();
    purgeAdminUi();
  }
  $("#reportContentButton").hidden = false;
  const affiliateButton = $("#affiliateApplyButton");
  // The application shortcut is for regular accounts. Master Admins manage
  // applications from the dedicated queue inside the Admin Hub instead.
  affiliateButton.hidden = user.adminMode === "master";
  affiliateButton.disabled = false;
  affiliateButton.textContent = user.isAffiliate
    ? `Partner · ${user.affiliateCode} · ${Number(user.referralCount || 0)}`
    : user.affiliateApplication?.status === "pending"
      ? "Affiliate Pending"
      : "Affiliate";
  $("#adminBoostTools").hidden = user.adminMode !== "master";
  if (user.adminMode === "master") finishReportMode();
  if (user.adminMode !== "master") finishBoostMode();
  updateHeaderArtistProfile();
  renderManagerAccountFilter();
  renderBoostMilestones();
  if (user.adminMode === "master" && $("#freeUploadsModal"))
    syncPendingUploads();
}
function renderBoostMilestones() {
  const goldTotal = Number(user?.adminFeatures || 0);
  const silverTotal = Number(user?.adminSilverFeatures || 0);
  const eligible = Boolean(user);
  $("#goldBoostTotal").textContent = goldTotal.toLocaleString();
  $("#silverBoostTotal").textContent = silverTotal.toLocaleString();
  $("#goldBoostTrophy").hidden = !eligible || goldTotal < 1;
  $("#silverBoostTrophy").hidden = !eligible || silverTotal < 1;
  $("#boostMilestones").hidden =
    !eligible || (goldTotal < 1 && silverTotal < 1);
}
function updateGuestProfile() {
  managerAccountFilter = null;
  purgeAdminUi();
  finishBoostMode();
  const remaining = Math.max(0, 5 - guestListenCount);
  $("#profileEmail").textContent = "Browse as guest";
  $("#notificationButton").hidden=true;$("#notificationCount").textContent="";$("#notificationList").replaceChildren();notificationRequest++;
  $("#privacyControls").hidden = true;
  $("#privacyPanel").hidden = true;
  $("#privacyStatus").textContent = "";
  $("#privacyNoticeStatus").replaceChildren();
  creatorTracks = []; creatorId = null; creatorPlayback.clear(); discoveryTracks.clear(); discoveryRequest++; $("#libraryFollowing").replaceChildren(); creatorRequest++; listenMeasurement = null; playbackRequest++;
  $("#accessBadge").textContent = "Guest";
  $("#trialTimer").textContent = `${remaining} of 5 free listens left`;
  $("#topAccess").textContent = `Guest · ${remaining}/5 * 10sec`;
  $("#uploadNavButton").hidden = true;
  $("#form").hidden = false;
  $("#bannedUploadNotice").hidden = true;
  $("#freeUploadNotice").hidden = true;
  $("#createCategory").hidden = true;
  $(".upload-categories").hidden = true;
  $("#playerLike").hidden = true;
  $("#accountAction").hidden = true;
  $("#manageGroupSubscription").hidden = true;
  $("#mobileGroupSubscription").hidden = true;
  $("#headerUpgrade").hidden = true;
  $("#cancelSubscriptionButton").hidden = true;
  $("#adminHubButton").hidden = true;
  pendingUploads = [];
  updateFreeUploadsCount();
  $("#reportContentButton").hidden = false;
  // Guests may see the Affiliate entry, but openAffiliateApplication() sends
  // them through the existing login/create-account gate before they can apply.
  $("#affiliateApplyButton").hidden = false;
  $("#affiliateApplyButton").disabled = false;
  $("#affiliateApplyButton").textContent = "Affiliate";
  $("#adminBoostTools").hidden = true;
  $("#boostMilestones").hidden = true;
  finishReportMode();
  updateHeaderArtistProfile();
}
function showGuestApp() {
  user = null;
  document.body.classList.remove("auth-active");
  document.body.classList.add("dashboard-active");
  $("#authScreen").hidden = true;
  $("#authScreen").setAttribute("aria-hidden", "true");
  $("#authScreen").classList.remove("guest-gate");
  $("#authScreen").classList.remove("account-gate");
  view("home");
  updateGuestProfile();
  load();
}
function showApp() {
  document.body.classList.remove("auth-active");
  document.body.classList.add("dashboard-active");
  $("#authScreen").hidden = true;
  $("#authScreen").setAttribute("aria-hidden", "true");
  $("#authScreen").classList.remove("guest-gate");
  $("#authScreen").classList.remove("account-gate");
  updateProfile();
  load();
  showPendingWarning();
}
function showPendingWarning() {
  const warning = user?.warnings?.[0];
  if (!warning) return;
  $("#warningMessage").textContent =
    `An Administrator has removed your content. Reason: ${warning.message}`;
  $("#warningModal").dataset.warningId = warning.id;
  $("#warningModal").hidden = false;
  $("#warningAcknowledge").focus();
}
$("#warningAcknowledge").onclick = async () => {
  const warningId = $("#warningModal").dataset.warningId;
  const response = await apiFetch(`/api/warnings/${warningId}/acknowledge`, {
    method: "POST",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    return alert(data.error || "The warning could not be acknowledged.");
  user = data;
  $("#warningModal").hidden = true;
  showPendingWarning();
};
function showAuth(blocking = false) {
  $("#expandedPlayer").hidden=true;
  $("#sharePanel").hidden=true;
  hideModals();
  audio.pause();
  if (blocking) {
    $("#authScreen").classList.add("guest-gate");
    $("#authScreen").classList.remove("account-gate");
  } else {
    document.body.classList.remove("auth-active");
    document.body.classList.add("dashboard-active");
    $("#authScreen").classList.remove("guest-gate");
    $("#authScreen").classList.add("account-gate");
  }
  $("#authScreen").hidden = false;
  $("#authScreen").removeAttribute("aria-hidden");
}
function closeAuthGate() {
  const screen = $("#authScreen");
  if (
    !screen.classList.contains("guest-gate") &&
    !screen.classList.contains("account-gate")
  )
    return;
  screen.hidden = true;
  screen.setAttribute("aria-hidden", "true");
  screen.classList.remove("guest-gate");
  screen.classList.remove("account-gate");
  document.body.classList.remove("auth-active");
  document.body.classList.add("dashboard-active");
}
$("#authClose").onclick = closeAuthGate;
$("#authScreen").onclick = (event) => {
  if (event.target === $("#authScreen")) closeAuthGate();
};
async function restoreSavedSession() {
  try {
    const response = await apiFetch("/api/auth/me", { cache: "no-store" });
    if (response.ok) {
      user = await response.json();
      // The backend has promoted any old bearer token to a 30-day HTTP-only cookie.
      sessionToken = "";
      localStorage.removeItem("d50_session");
      showApp();
      return;
    }

    // Only remove a saved token when the server confirms that it is invalid.
    if (response.status === 401 || response.status === 403) {
      sessionToken = "";
      localStorage.removeItem("d50_session");
    }
  } catch (error) {
    // Keep the local token during temporary network or Render wake-up errors.
    console.error("Could not restore the saved session:", error);
  }

  showGuestApp();
}
$("#authSwitch").onclick = () => {
  signupMode = !signupMode;
  $("#authTitle").textContent = signupMode
    ? "Create your free account"
    : "Welcome back";
  $("#authSubtitle").textContent = signupMode
    ? "Sign up to unlock five full-length songs."
    : "Log in to continue with your account.";
  $("#authSubmit").textContent = signupMode ? "Create free account" : "Log in";
  $("#authSwitch").textContent = signupMode
    ? "Already have an account? Log in"
    : "New to D50? Create a free account";
  $("#authMessage").textContent = "";
};
$("#authForm").onsubmit = async (event) => {
  event.preventDefault();
  $("#authMessage").textContent = "Please wait…";
  const response = await fetch(`/api/auth/${signupMode ? "signup" : "login"}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: $("#authEmail").value,
      password: $("#authPassword").value,
    }),
  });
  const data = await response.json();
  if (!response.ok)
    return ($("#authMessage").textContent =
      data.error || "Could not continue.");
  // Authentication is persisted by a secure 30-day HTTP-only cookie.
  sessionToken = "";
  localStorage.removeItem("d50_session");
  creatorPlayback.clear();creatorTracks=[];savedSongs=[];discoveryTracks.clear();
  adminCatalog=[];adminCatalogTotal=0;adminCatalogHasMore=false;adminCatalogRequest++;
  user = data.user;
  $("#authForm").reset();
  guestPreviewActive = false;
  audio.pause();
  resetPlaybackTimers();
  audio.removeAttribute("src");
  audio.load();
  currentId = null;
  resetPlayerVisibility();
  queue = [];
  nextUpIds = [];
  manualQueueSlots=Array(4).fill(null);queueSlotVersions=Array(4).fill(0);
  $("#now").textContent = "Choose a song";
  $("#nowArtist").textContent="D50 Music";
  syncProgress();
  showApp();
};
$("#accountAction").onclick = async () => {
  try {
    await apiFetch("/api/auth/logout", { method: "POST" });
  } catch {
    // Local session state is still cleared below if the server is unavailable.
  } finally {
    audio.pause();
    resetPlaybackTimers();
    audio.removeAttribute("src");
    audio.load();
    sessionToken = "";
    localStorage.removeItem("d50_session");
    user = null;
    homeChart=[];homeDiscovery={hall:[],rising:[],gems:[],spotlights:[],gemsAvailable:false};homeChartRequest++;homeChartState="loading";
    creatorPlayback.clear();creatorTracks=[];savedSongs=[];
    adminCatalog=[];adminCatalogTotal=0;adminCatalogHasMore=false;adminCatalogRequest++;$("#storageLabel").textContent="—";$("#adminCatalogQuery").value="";renderUploadedSongsManager();
    discoveryRelated="";discoveryGenre="";discoveryMatches=[];discoveryRequest++;discoveryTracks.clear();
    $("#expandedPlayer").hidden=true;$("#sharePanel").hidden=true;sharedSongRequest++;
    activeRelease=null;releaseRequest++;releaseAvailable=[];releaseSelection=[];musicTrackCache.clear();historyRequest++;
    $("#recentlyPlayedSongs").replaceChildren();
    songs = [];
    categories = [];
    managedUploads = [];
    queue = [];
    currentId = null;
    resetPlayerVisibility();
    nextUpIds = [];
    manualQueueSlots=Array(4).fill(null);queueSlotVersions=Array(4).fill(0);
    guestPreviewActive = false;
    guestListenCount = 0;
    localStorage.setItem("d50_guest_listens", "0");
    $("#now").textContent = "Choose a song";
  $("#nowArtist").textContent="D50 Music";
    syncProgress();
    showGuestApp();
  }
};
$("#headerAccountIcon").onclick = () => {
  if (user) openCreator(user.id);
  else showAccountGate();
};
$("#topAccess").onclick = () => {
  if (!user) showAccountGate();
  else if (user.paid) openCancelSubscription();
};
function openCancelSubscription() {
  if (!user?.paid || user.adminMode) return;
  $("#cancelSubscriptionMessage").textContent = "";
  $("#cancelSubscriptionModal").hidden = false;
  $("#keepPremiumButton").focus();
}
$("#cancelSubscriptionButton").onclick = openCancelSubscription;
$("#keepPremiumButton").onclick = () => {
  $("#cancelSubscriptionModal").hidden = true;
};
$("#confirmCancelSubscription").onclick = async () => {
  const button = $("#confirmCancelSubscription");
  button.disabled = true;
  $("#cancelSubscriptionMessage").textContent = "Cancelling Premium…";
  try {
    const response = await apiFetch("/api/auth/cancel-subscription", {
      method: "POST",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("#cancelSubscriptionMessage").textContent =
        data.error || "Premium could not be cancelled.";
      return;
    }
    user = data;
    hideModals();
    updateProfile();
    await load();
  } finally {
    button.disabled = false;
  }
};
$("#headerUpgrade").onclick = () => showPremium(true);
$$(".modal-close").forEach(
  (button) =>
    (button.onclick =
      button.id === "reportConfirmationClose" ? finishReportMode : hideModals),
);
async function requestStripeCheckout(button, purchase, code = "") {
  if (!user) return showAccountGate();
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "Opening Stripe…";
  try {
    const response = await apiFetch("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ purchase, code }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.url) {
      if (code) $("#affiliateCheckoutMessage").textContent = data.error || "The code could not be applied.";
      else alert(data.error || "Stripe checkout could not be opened.");
      return;
    }
    window.location.assign(data.url);
  } catch (error) {
    console.error("Stripe checkout failed:", error);
    alert("Stripe checkout could not be opened. Please try again.");
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}
$("#upgradeNow").onclick = () =>
  requestStripeCheckout($("#upgradeNow"), "personal");
$("#affiliateCheckoutForm").onsubmit = (event) => {
  event.preventDefault();
  $("#affiliateCheckoutMessage").textContent = "";
  requestStripeCheckout($("#affiliateCheckoutButton"), "personal", $("#affiliateCheckoutCode").value.trim().toUpperCase());
};

$("#groupBuySlots").onclick = () =>
  requestStripeCheckout($("#groupBuySlots"), "extra_slots");
setInterval(() => {
  if (user?.adminMode === "master" && !document.hidden)
    syncPendingUploads();
}, 3000);
restoreSavedSession();
