/* ═══════════════════════════════════════════════════════════════
   GUILDCODE — Firebase Configuration
   Uses Firebase Compat SDK (no build tools needed)
   ═══════════════════════════════════════════════════════════════ */

// Firebase config
const firebaseConfig = {
    apiKey: "AIzaSyAaDUyH0sDAx9-ciBgdSeKic9-3ZO5E-G8",
    authDomain: "guildcode.firebaseapp.com",
    projectId: "guildcode",
    storageBucket: "guildcode.firebasestorage.app",
    messagingSenderId: "812873599275",
    appId: "1:812873599275:web:9c5e356a8fdd7684759d6e",
    measurementId: "G-Z0X8XT1X01"
};

// Initialize Firebase (compat mode — loaded via CDN script tags)
const fbApp = firebase.initializeApp(firebaseConfig);
const fbAuth = firebase.auth();
const fbDB = firebase.firestore();

// Configurações de rede: sem cache persistente local (IndexedDB) para evitar dados obsoletos ou resets de conta
try {
    const firestoreSettings = {
        experimentalForceLongPolling: true,
        merge: true
    };

    if (typeof firebase.firestore.memoryLocalCache === 'function') {
        firestoreSettings.cache = firebase.firestore.memoryLocalCache();
    }

    fbDB.settings(firestoreSettings);
} catch (e) {
    // Configurações já aplicadas
}

console.log('[Firebase] Inicializado em modo servidor direto (sem cache local persistente).');

/* ═══════════════════════════════════════════════════════════════
   PASS-THROUGH CACHE MANAGER (SEM CACHE LOCAL NO NAVEGADOR)
   Mantém compatibilidade de interface sem salvar progresso/dados
   de conta em localStorage ou memória obsoleta.
   ═══════════════════════════════════════════════════════════════ */
class SWRCacheManager {
    constructor() {
        this.memoryCache = new Map();
        this.prefix = 'gc_swr_';
        this.purgeLegacyUserCaches();
    }

    purgeLegacyUserCaches() {
        try {
            if (typeof localStorage === 'undefined') return;
            const prefixesToPurge = ['gc_save_', 'gc_swr_', 'guildcode_pts_', 'gc_last_daily_backup_'];
            const keysToRemove = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && prefixesToPurge.some(p => k.startsWith(p))) {
                    keysToRemove.push(k);
                }
            }
            keysToRemove.forEach(k => localStorage.removeItem(k));
        } catch (e) {}
    }

    get(_key) {
        return null;
    }

    set(_key, _data) {
        // Intencionalmente desativado: nenhum dado de conta/progresso é salvo no cache local
    }

    remove(key) {
        if (!key) return;
        this.memoryCache.delete(key);
        try {
            localStorage.removeItem(this.prefix + key);
        } catch (e) {}
    }

    pruneOldEntries() {
        this.purgeLegacyUserCaches();
    }

    async fetchWithSWR(_key, fetcherFn, _onUpdateFn) {
        return await fetcherFn();
    }
}

// Instância global (pass-through sem cache local)
const swrCache = new SWRCacheManager();


