/* ═══════════════════════════════════════════════════════════════
   CODE LEVELER — PROCEDURAL TRAINING SYSTEM (PTS)
   PTSRepositories: Persistência de Perfil, Guilda e Histórico
   ═══════════════════════════════════════════════════════════════ */

class PTSRepositories {
    constructor() {
        this.storageKeyPrefix = 'guildcode_pts_';
    }

    /**
     * Salva o perfil do jogador diretamente no Firestore (sem cache local)
     */
    async savePlayerProfile(profile) {
        if (!profile || !profile.playerId) return;
        const data = profile.toJSON ? profile.toJSON() : profile;

        try {
            if (typeof firebase !== 'undefined' && firebase.firestore) {
                const db = firebase.firestore();
                await db.collection('pts_player_profiles').doc(profile.playerId).set(data, { merge: true });
            }
        } catch (e) {
            console.warn('[PTS Persistence] Erro ao salvar no Firestore:', e);
        }
    }

    /**
     * Carrega o perfil de aprendizagem do jogador diretamente do Firestore (sem cache local)
     */
    async loadPlayerProfile(playerId) {
        if (!playerId) return new PlayerLearningProfile('guest');

        try {
            if (typeof firebase !== 'undefined' && firebase.firestore) {
                const db = firebase.firestore();
                const doc = await db.collection('pts_player_profiles').doc(playerId).get();
                if (doc.exists) {
                    return new PlayerLearningProfile(playerId, doc.data());
                }
            }
        } catch (e) {
            console.warn('[PTS Persistence] Erro ao ler do Firestore:', e);
        }

        return new PlayerLearningProfile(playerId);
    }

    /**
     * Salva a configuração de Guilda diretamente no Firestore (sem cache local)
     */
    async saveGuildConfig(guildConfig) {
        if (!guildConfig || !guildConfig.guildId) return;

        try {
            if (typeof firebase !== 'undefined' && firebase.firestore) {
                const db = firebase.firestore();
                await db.collection('pts_guild_configs').doc(guildConfig.guildId).set(guildConfig, { merge: true });
            }
        } catch (e) {}
    }
}

if (typeof module !== 'undefined') {
    module.exports = PTSRepositories;
}
if (typeof window !== 'undefined') {
    window.PTSRepositories = PTSRepositories;
}
