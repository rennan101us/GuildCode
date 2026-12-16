/* ═══════════════════════════════════════════════════════════════
   CODE LEVELER — Game Engine
   State management, progress tracking, persistence, event bus.
   ═══════════════════════════════════════════════════════════════ */

class GameEngine {
    constructor() {
        this.state = this.getDefaultState();
        this._cloudLoaded = false;
        this._cloudUid = null;
        this._saveInFlight = null;
        this._savePending = false;
    }

    getDefaultState() {
        return {
            playerName: "",
            currentScreen: "loading",
            currentChapter: 0,
            currentActivity: -1,
            chapterStep: 0,
            xp: 0,
            level: 1,
            tokens: 100, // Moeda Oficial: Tokens
            streak: {
                current: 0,
                best: 0,
                lastActivityDate: null, // ISO string YYYY-MM-DD
                history: {}, // { 'YYYY-MM-DD': true }
                freezes: 0
            },
            raidInventory: {
                soloPotions: 2, // Poção de Cura Individual da Raid (recupera HP individual)
                groupPotions: 1 // Elixir de Cura Coletiva da Raid (recupera HP de toda a Party)
            },
            redeemedRewards: {
                absences: 0, // Máx 12
                extraPoints: 0.0, // Máx 4.0
                history: []
            },
            renome: 80, // Renome Inicial: 80 (Elo Scriptling 0-99)
            codePower: 1000,
            pvpWins: 0,
            pvpLosses: 0,
            winStreak: 0,
            pvpTierRewardsClaimed: {}, // { [tierName]: true }
            stats: {
                executions: 0,
                activitiesCompleted: 0,
                errorsFixed: 0
            },
            abyss: {
                completedChambers: {}, // { "sq0_1": true, ... }
                claimedRewards: {},   // { "0": true, ... }
                seasonCycle: this.getCurrentAbyssSeasonCycle ? this.getCurrentAbyssSeasonCycle() : '2026_c17'
            },
            notepad: "", // Anotações do jogador (Grimório de Notas)
            subclass: null, // 'hardcoder' | 'analyst' | 'debugger' | 'reviewer' | 'cheatcode'
            skillPoints: 0,
            skillsUnlocked: {}, // { 'skill_id': true }
            chapters: {},
            systems: {},
            tutorialStepsCompleted: {},
            chapterUnlocks: [0],
            prologueStep: 0,
            initialized: false,
            introCompleted: false,
            onboardingCompleted: false,
            storyViewed: {},
            unlockedAvatars: ['02'], // Neon Coder como avatar inicial padrão
            worldId: null, // 'c_lang' | 'csharp_unity'
            statPoints: 0, // Pontos de status disponíveis para distribuir nos avatares
            avatarStats: {}, // { [avatarId]: { hp, atk, def, spd } } pontos distribuídos
            artifacts: [], // Lista de artefatos obtidos pelo jogador [{ id, baseId, name, type, stars, statType, isPercent, value, ... }]
            avatarArtifacts: {}, // { [avatarId]: { crown: artId, chalice: artId, ring: artId, anklet: artId } }
            bossesDefeated: {} // { [bossId]: { completedAt, chapterId, tokensClaimed, timesDefeated } }
        };
    }

    _generateChecksum(state) {
        // Simple fast hash for tamper detection across key state metrics
        const seed = "GC_SECURE_2026";
        const keys = [
            state.playerName || '',
            state.level || 1,
            state.xp || 0,
            Object.keys(state.chapters || {}).length,
            state.stats?.activitiesCompleted || 0,
            seed
        ].join('::');
        let hash = 0;
        for (let i = 0; i < keys.length; i++) {
            const char = keys.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash |= 0;
        }
        return hash.toString(16);
    }

    _sanitizeState(state) {
        if (!state) return this.getDefaultState();

        // 1. Validação estrita de Capítulos e Atividades Concluídas
        if (!state.chapters || typeof state.chapters !== 'object') {
            state.chapters = {};
        }

        const isCSharp = state.worldId === 'csharp_unity';
        const activeList = (isCSharp && typeof CSHARP_CHAPTERS !== 'undefined') 
            ? CSHARP_CHAPTERS 
            : ((typeof CHAPTERS !== 'undefined' && Array.isArray(CHAPTERS)) ? CHAPTERS : []);
        const validChapterIds = activeList.length > 0 ? activeList.map(c => c.id) : (isCSharp ? Array.from({length: 38}, (_, i) => i) : [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]);

        // Se o currentChapter ou level for avançado, auto-preenche capítulos anteriores para evitar inconsistências
        const currentCh = typeof state.currentChapter === 'number' ? state.currentChapter : (typeof state.chapter === 'number' ? state.chapter : 0);
        if (currentCh > 0) {
            validChapterIds.forEach(chId => {
                if (chId < currentCh) {
                    const chapterMeta = activeList.find(c => c.id === chId);
                    const actCount = (chapterMeta && chapterMeta.activities) ? chapterMeta.activities.length : 3;
                    if (!state.chapters[chId]) {
                        const filled = { completed: true };
                        for (let a = 1; a <= actCount; a++) filled[`act${a}`] = true;
                        state.chapters[chId] = filled;
                    } else {
                        state.chapters[chId].completed = true;
                    }
                }
            });
        }

        // Calcula quantas atividades foram concluídas
        let legitCompletedActs = 0;
        let legitCompletedChapters = 0;

        validChapterIds.forEach(chId => {
            const chState = state.chapters[chId];
            if (chState) {
                const chapterMeta = activeList.find(c => c.id === chId);
                const actCount = (chapterMeta && chapterMeta.activities) ? chapterMeta.activities.length : 3;
                let actsDone = 0;
                for (let a = 1; a <= actCount; a++) {
                    if (chState[`act${a}`]) {
                        actsDone++;
                        legitCompletedActs++;
                    }
                }
                if (chState.completed || actsDone >= actCount) {
                    chState.completed = true;
                    legitCompletedChapters++;
                }
            }
        });

        // 2. Validação e Reset Quinzenal do Abismo (Ciclo de 15 dias)
        const currentAbyssCycle = this.getCurrentAbyssSeasonCycle();
        if (!state.abyss || typeof state.abyss !== 'object') {
            state.abyss = { completedChambers: {}, claimedRewards: {}, seasonCycle: currentAbyssCycle };
        } else {
            if (!state.abyss.completedChambers || typeof state.abyss.completedChambers !== 'object') {
                state.abyss.completedChambers = {};
            }
            if (!state.abyss.claimedRewards || typeof state.abyss.claimedRewards !== 'object') {
                state.abyss.claimedRewards = {};
            }
            // Se o ciclo gravado for diferente do ciclo atual de 15 dias, reseta o progresso das câmaras e baús
            if (state.abyss.seasonCycle !== currentAbyssCycle) {
                console.log(`[Abyss] Novo ciclo quinzenal detectado (${state.abyss.seasonCycle} -> ${currentAbyssCycle}). Resetando progresso do Abismo.`);
                state.abyss.completedChambers = {};
                state.abyss.claimedRewards = {};
                state.abyss.seasonCycle = currentAbyssCycle;
                state.abyss.lastResetAt = new Date().toISOString();
            }
        }

        // 3. Normalização de XP e Level (Não destrutivo para ajustes manuais/recompensas do Mestre)
        if (state.level === undefined || state.level === null || state.level < 1) {
            state.level = 1;
        } else {
            state.level = Math.max(1, Math.min(100, Math.floor(state.level)));
        }

        if (state.xp === undefined || state.xp === null || state.xp < 0) {
            state.xp = 0;
        } else {
            state.xp = Math.max(0, Math.floor(state.xp));
        }

        // 4. Normalização de Tokens da Guilda (Não destrutivo para tokens atribuídos pelo Mestre)
        if (state.tokens === undefined || state.tokens === null || state.tokens < 0) {
            state.tokens = 0;
        } else {
            state.tokens = Math.max(0, Math.floor(state.tokens));
        }

        // 5. Validação de Resgates na Loja e PVP
        if (state.renome === undefined || state.renome === null) {
            state.renome = 80;
        } else {
            state.renome = Math.max(0, Math.floor(state.renome));
        }
        if (!state.redeemedRewards || typeof state.redeemedRewards !== 'object') {
            state.redeemedRewards = { absences: 0, extraPoints: 0.0, history: [] };
        }
        if (!state.pvpTierRewardsClaimed || typeof state.pvpTierRewardsClaimed !== 'object') {
            state.pvpTierRewardsClaimed = {};
        }

        // 6. Cadeia de Desbloqueio de Capítulos
        const legitUnlocks = [0];
        validChapterIds.forEach(id => {
            if (id > 0) {
                const prevDone = state.chapters[id - 1] && state.chapters[id - 1].completed;
                if (prevDone || id <= currentCh) {
                    legitUnlocks.push(id);
                }
            }
        });
        state.chapterUnlocks = legitUnlocks;

        // 7. Stat Points retroativos: concede pontos para jogadores que já tinham nível
        // antes do sistema de stat points existir. Só preenche se statPoints nunca foi inicializado.
        if (!state.avatarStats) state.avatarStats = {};
        if ((state.statPoints === undefined || state.statPoints === null) && state.level > 1) {
            const isCSharp = state.worldId === 'csharp_unity';
            const ptsPerLevel = isCSharp ? 3 : 5;
            // Pontos que o jogador teria ganho do level 2 até o level atual
            const levelsEarned = Math.max(0, (state.level || 1) - 1);
            state.statPoints = levelsEarned * ptsPerLevel;
        } else if (state.statPoints === undefined || state.statPoints === null) {
            state.statPoints = 0;
        }

        // 8. Sistema de Artefatos
        if (!Array.isArray(state.artifacts)) {
            state.artifacts = [];
        }
        if (!state.avatarArtifacts || typeof state.avatarArtifacts !== 'object' || Array.isArray(state.avatarArtifacts)) {
            state.avatarArtifacts = {};
        }

        // 9. Sistema de Avatares Desbloqueados
        if (!Array.isArray(state.unlockedAvatars) || state.unlockedAvatars.length === 0) {
            state.unlockedAvatars = ['02'];
        } else {
            // Remove duplicatas e garante formatação de strings de 2 dígitos
            state.unlockedAvatars = Array.from(new Set(state.unlockedAvatars.map(String)));
        }

        // 10. Normalização Canônica e Preservação de Bosses Derrotados (Boss Skills & Raids)
        const rawBosses = state.bossesDefeated || state.defeatedBosses || {};
        const normalizedBosses = {};
        if (rawBosses && typeof rawBosses === 'object') {
            Object.keys(rawBosses).forEach(key => {
                const val = rawBosses[key];
                if (!val) return;
                let chNum = null;
                if (key.startsWith('boss_ch')) {
                    chNum = parseInt(key.replace('boss_ch', ''), 10);
                } else if (key.startsWith('boss_')) {
                    chNum = parseInt(key.replace('boss_', ''), 10);
                } else if (!isNaN(parseInt(key, 10))) {
                    chNum = parseInt(key, 10);
                }

                const canonicalKey = (chNum !== null && !isNaN(chNum)) ? `boss_ch${chNum}` : key;
                if (typeof val === 'boolean') {
                    if (val === true) {
                        normalizedBosses[canonicalKey] = {
                            completedAt: Date.now(),
                            chapterId: chNum !== null ? chNum : 0,
                            tokensClaimed: true,
                            timesDefeated: 1
                        };
                    }
                } else if (typeof val === 'object') {
                    normalizedBosses[canonicalKey] = {
                        completedAt: val.completedAt || Date.now(),
                        chapterId: val.chapterId !== undefined ? val.chapterId : (chNum !== null ? chNum : 0),
                        tokensClaimed: val.tokensClaimed !== undefined ? val.tokensClaimed : true,
                        crystalsClaimed: !!val.crystalsClaimed,
                        timesDefeated: Math.max(1, Number(val.timesDefeated || 1))
                    };
                }
            });
        }
        state.bossesDefeated = normalizedBosses;

        return state;
    }

    load() {
        // Cache local desativado: o progresso do usuário é carregado exclusivamente do Firestore
        return false;
    }

    save() {
        this.state = this._sanitizeState(this.state);

        // Sem cache local: grava imediatamente no Firestore apenas quando uma ação importante ocorre
        if (typeof authManager !== 'undefined' && typeof authManager.isSignedIn === 'function' && authManager.isSignedIn()) {
            this.saveToCloud(true);
        }
    }

    resetGame() {
        // Apenas redefine o estado em memória da sessão local do navegador, NUNCA apaga da nuvem no logout
        this._cloudLoaded = false;
        this._cloudUid = null;
        this._savePending = false;
        this.state = this.getDefaultState();
    }

    // ─── CÓDIGO DE RESGATE / BACKUP PORTÁTIL (VINCULADO EXCLUSIVAMENTE À CONTA) ───
    exportSaveCode() {
        if (typeof authManager === 'undefined' || !authManager.isSignedIn()) {
            throw new Error('Você precisa estar autenticado em sua conta para gerar o código de save.');
        }
        const user = authManager.getCurrentUser();
        const uid = user?.uid;
        if (!uid) {
            throw new Error('Identificador da conta não encontrado.');
        }

        const payload = {
            v: 1,
            uid: uid,
            email: user?.email || '',
            exportedAt: Date.now(),
            state: this._sanitizeState(this.state)
        };

        const jsonStr = JSON.stringify(payload);
        // Codifica para Base64 seguro com suporte a Unicode (UTF-8)
        const encoded = btoa(unescape(encodeURIComponent(jsonStr)));
        return `GCSAVE-${encoded}`;
    }

    async importSaveCode(saveCodeStr) {
        if (typeof authManager === 'undefined' || !authManager.isSignedIn()) {
            throw new Error('Faça login na sua conta antes de importar o código de save.');
        }
        const user = authManager.getCurrentUser();
        const currentUid = user?.uid;
        if (!currentUid) {
            throw new Error('Usuário não autenticado.');
        }

        const raw = String(saveCodeStr || '').trim();
        if (!raw.startsWith('GCSAVE-')) {
            throw new Error('Formato de código inválido! O código deve começar com "GCSAVE-".');
        }

        const base64Data = raw.slice(7).trim();
        let payload;
        try {
            const decodedJson = decodeURIComponent(escape(atob(base64Data)));
            payload = JSON.parse(decodedJson);
        } catch (e) {
            throw new Error('Código corrompido ou ilegível. Verifique se copiou o texto completo.');
        }

        if (!payload || typeof payload !== 'object' || !payload.uid || !payload.state) {
            throw new Error('Estrutura de dados do código inválida ou corrompida.');
        }

        // Validação estrita de posse de conta: o código só pode ser importado na mesma conta
        if (payload.uid !== currentUid) {
            const codeEmail = payload.email ? ` da conta (${payload.email})` : '';
            throw new Error(`Este código de save pertence a outro aventureiro${codeEmail}. Por segurança, ele só pode ser restaurado na mesma conta.`);
        }

        // Aplica o estado higienizado e sincroniza imediatamente com a nuvem e cache local
        this.state = { ...this.getDefaultState(), ...this._sanitizeState(payload.state) };
        this.state.initialized = true;
        this.save();
        await this.saveToCloud(true);
        return true;
    }

    isIntroCompleted() {
        return !!this.state.introCompleted;
    }

    completeIntro() {
        this.state.introCompleted = true;
        this.save();
    }

    // ─── NOTEPAD / GRIMÓRIO DE ANOTAÇÕES ───
    getNotepad() {
        return this.state.notepad || "";
    }

    setNotepad(text) {
        this.state.notepad = String(text || "");
    }

    isOnboardingCompleted() {
        return !!this.state.onboardingCompleted;
    }

    completeOnboarding() {
        this.state.onboardingCompleted = true;
        this.state.introCompleted = true;
        this.save();
    }

    markStoryViewed(chapterId) {
        if (!this.state.storyViewed) this.state.storyViewed = {};
        this.state.storyViewed[chapterId] = true;
        this.save();
    }

    isStoryViewed(chapterId) {
        return !!(this.state.storyViewed && this.state.storyViewed[chapterId]);
    }

    setPlayerName(name) {
        this.state.playerName = name;
        this.state.initialized = true;
        this.save();
    }

    setTheme(themeName) {
        this.state.theme = themeName || 'sololeveling';
        this.save();
    }

    getPlayerName() {
        return this.state.playerName || "Aventureiro";
    }

    // ─── LEVEL & XP ───
    getXP() { return this.state.xp; }
    getLevel() { return this.state.level; }

    addXP(amount) {
        let finalAmount = amount;
        
        // Aplica o bônus passivo EXCLUSIVO do avatar atualmente equipado
        if (typeof getAvatarSkillBonus === 'function') {
            const xpBonusRate = getAvatarSkillBonus('xp_boost');
            if (xpBonusRate > 0 && !window._currentActivityFailed) {
                const bonusXP = Math.round(finalAmount * xpBonusRate);
                finalAmount += bonusXP;
                if (typeof notifyAvatarSkillTrigger === 'function') {
                    notifyAvatarSkillTrigger(`+${Math.round(xpBonusRate * 100)}% XP Bônus (1ª Tentativa)`);
                }
            }

            // Bug Alchemist (11): Transmutação Lógica - cada 150 XP ganhos convertem em +15 Tokens
            const xpToTokensRate = getAvatarSkillBonus('xp_to_tokens');
            if (xpToTokensRate > 0) {
                this.state.bugAlchemistXpPool = (this.state.bugAlchemistXpPool || 0) + finalAmount;
                if (this.state.bugAlchemistXpPool >= 150) {
                    const transmutations = Math.floor(this.state.bugAlchemistXpPool / 150);
                    this.state.bugAlchemistXpPool = this.state.bugAlchemistXpPool % 150;
                    const tokensReward = transmutations * xpToTokensRate;
                    this.addTokens(tokensReward);
                    if (typeof notifyAvatarSkillTrigger === 'function') {
                        notifyAvatarSkillTrigger(`+${tokensReward} Tokens por XP`);
                    }
                }
            }
        }

        this.state.xp += finalAmount;
        let leveledUp = false;
        while (this.state.xp >= this.getXPToNextLevel()) {
            this.state.xp -= this.getXPToNextLevel();
            this.state.level++;
            leveledUp = true;
            if (this.state.level >= 5) {
                this.state.skillPoints = (this.state.skillPoints || 0) + 1;
            }
            // Concede pontos de status ao subir de nível
            this._grantStatPoints();
        }
        this.save();
        if (leveledUp && typeof authManager !== 'undefined' && authManager.isSignedIn()) {
            authManager.createProgressSnapshot(`level_up_${this.state.level}`, this.state).catch(() => {});
        }
        return leveledUp;
    }

    // ─── SUBCLASSES & SKILL TREE ───
    getSubclass() {
        return this.state.subclass || null;
    }

    getSkillPoints() {
        return this.state.skillPoints || 0;
    }

    hasSkill(skillId, user) {
        if (typeof SkillTreeManager !== 'undefined') {
            return SkillTreeManager.hasSkill(this.state, skillId, user);
        }
        if (this.state.subclass === 'cheatcode') return true;
        return !!(this.state.skillsUnlocked && this.state.skillsUnlocked[skillId]);
    }

    chooseSubclass(subclassId, user) {
        if (typeof SkillTreeManager !== 'undefined') {
            const res = SkillTreeManager.chooseSubclass(this.state, subclassId, user);
            if (res.success) this.save();
            return res;
        }
        this.state.subclass = subclassId;
        this.save();
        return { success: true };
    }

    unlockSkill(skillId, user) {
        if (typeof SkillTreeManager !== 'undefined') {
            const res = SkillTreeManager.unlockSkill(this.state, skillId, user);
            if (res.success) this.save();
            return res;
        }
        return { success: false, reason: "SkillTreeManager não disponível." };
    }

    getXPToNextLevel() {
        return this.state.level * 100;
    }

    getXPPercent() {
        return Math.min(100, Math.round((this.state.xp / this.getXPToNextLevel()) * 100));
    }

    // ─── STAT POINTS (Sistema de Distribuição RPG) ───

    /**
     * Pontos concedidos por level-up.
     * C (c_lang): 5 pontos/nível — menos missões, progressão mais compacta.
     * C# (csharp_unity): 3 pontos/nível — 190 missões, progressão mais granular.
     */
    _grantStatPoints() {
        const isCSharp = this.state.worldId === 'csharp_unity';
        const pointsPerLevel = isCSharp ? 3 : 5;
        this.state.statPoints = (this.state.statPoints || 0) + pointsPerLevel;
    }

    /**
     * Retorna o total de pontos que o jogador conquistou e pode distribuir para CADA personagem.
     * Se o jogador tem 50 pontos, cada personagem tem seu próprio teto de 50 pontos.
     */
    getTotalStatPoints() {
        const isCSharp = this.state.worldId === 'csharp_unity';
        const ptsPerLevel = isCSharp ? 3 : 5;
        const levelsEarned = Math.max(0, (this.state.level || 1) - 1);
        const calculatedPoints = levelsEarned * ptsPerLevel;
        return Math.max(calculatedPoints, this.state.statPoints || 0);
    }

    getAvatarStatPoints(avatarId) {
        if (!this.state.avatarStats) this.state.avatarStats = {};
        const def = { hp: 0, atk: 0, def: 0, spd: 0 };
        return Object.assign({}, def, this.state.avatarStats[avatarId] || {});
    }

    getAvatarAllocatedPoints(avatarId) {
        const pts = this.getAvatarStatPoints(avatarId);
        return (pts.hp || 0) + (pts.atk || 0) + (pts.def || 0) + (pts.spd || 0);
    }

    getAvatarAvailableStatPoints(avatarId) {
        const total = this.getTotalStatPoints();
        const allocated = this.getAvatarAllocatedPoints(avatarId);
        return Math.max(0, total - allocated);
    }

    /**
     * Distribui (+1) ou remove (-1) um ponto de status de um avatar específico.
     * Cada avatar pode receber até o total de pontos conquistados pelo jogador.
     */
    distributeStatPoint(avatarId, stat, delta) {
        const validStats = ['hp', 'atk', 'def', 'spd'];
        if (!validStats.includes(stat)) {
            return { success: false, reason: 'Atributo inválido.' };
        }
        if (!this.state.avatarStats) this.state.avatarStats = {};
        if (!this.state.avatarStats[avatarId]) {
            this.state.avatarStats[avatarId] = { hp: 0, atk: 0, def: 0, spd: 0 };
        }

        const available = this.getAvatarAvailableStatPoints(avatarId);
        const current = this.state.avatarStats[avatarId][stat] || 0;

        if (delta > 0) {
            if (available <= 0) {
                return { success: false, reason: 'Todos os pontos disponíveis deste personagem já foram alocados.' };
            }
            this.state.avatarStats[avatarId][stat] = current + 1;
        } else if (delta < 0) {
            if (current <= 0) {
                return { success: false, reason: 'Nenhum ponto alocado neste atributo.' };
            }
            this.state.avatarStats[avatarId][stat] = current - 1;
        } else {
            return { success: false, reason: 'Delta inválido.' };
        }

        this.save();
        return { success: true };
    }

    /**
     * Devolve todos os pontos distribuídos no avatar especificado para o pool desse avatar.
     */
    resetAvatarStatPoints(avatarId) {
        if (!this.state.avatarStats || !this.state.avatarStats[avatarId]) {
            return { success: true, returned: 0 };
        }
        const pts = this.state.avatarStats[avatarId];
        const total = (pts.hp || 0) + (pts.atk || 0) + (pts.def || 0) + (pts.spd || 0);
        this.state.avatarStats[avatarId] = { hp: 0, atk: 0, def: 0, spd: 0 };
        this.save();
        return { success: true, returned: total };
    }

    // ─── SISTEMA DE ARTEFATOS ───
    getArtifacts() {
        if (!Array.isArray(this.state.artifacts)) {
            this.state.artifacts = [];
        }
        return this.state.artifacts;
    }

    getArtifactsByType(type) {
        return this.getArtifacts().filter(a => a.type === type);
    }

    getArtifactById(artifactId) {
        return this.getArtifacts().find(a => a.id === artifactId) || null;
    }

    isInventoryFull(type = null) {
        const artifacts = this.getArtifacts();
        const maxTotal = (typeof MAX_TOTAL_ARTIFACTS !== 'undefined') ? MAX_TOTAL_ARTIFACTS : 96;
        if (artifacts.length >= maxTotal) return true;

        if (type) {
            const maxPerType = (typeof MAX_ARTIFACTS_PER_TYPE !== 'undefined') ? MAX_ARTIFACTS_PER_TYPE : 24;
            const inType = artifacts.filter(a => a.type === type).length;
            return inType >= maxPerType;
        }
        return false;
    }

    addArtifact(artifact) {
        if (!artifact || !artifact.id) return { success: false, reason: 'Artefato inválido.' };
        if (this.isInventoryFull(artifact.type)) {
            return { success: false, isFull: true, reason: 'Inventário de artefatos lotado.' };
        }

        if (!Array.isArray(this.state.artifacts)) {
            this.state.artifacts = [];
        }
        if (!Array.isArray(this.state.seenArtifactIds)) {
            this.state.seenArtifactIds = [];
        }
        this.state.artifacts.push(artifact);
        this.save();
        return { success: true, artifact };
    }

    hasUnseenArtifacts() {
        if (!Array.isArray(this.state.artifacts) || this.state.artifacts.length === 0) return false;
        const seen = Array.isArray(this.state.seenArtifactIds) ? this.state.seenArtifactIds : [];
        return this.state.artifacts.some(art => art && art.id && !seen.includes(art.id));
    }

    isArtifactNew(artifactId) {
        if (!artifactId) return false;
        const seen = Array.isArray(this.state.seenArtifactIds) ? this.state.seenArtifactIds : [];
        return !seen.includes(artifactId);
    }

    markArtifactAsSeen(artifactId) {
        if (!artifactId) return false;
        if (!Array.isArray(this.state.seenArtifactIds)) {
            this.state.seenArtifactIds = [];
        }
        if (!this.state.seenArtifactIds.includes(artifactId)) {
            this.state.seenArtifactIds.push(artifactId);
            return true;
        }
        return false;
    }

    hasUnseenAbyssFloors() {
        const isCSharp = (this.state && this.state.worldId === 'csharp_unity') ||
                         (typeof authManager !== 'undefined' && authManager.userData && authManager.userData.worldId === 'csharp_unity');
        const total = isCSharp ? 38 : 16;
        const seenFloors = Array.isArray(this.state.seenAbyssFloors) ? this.state.seenAbyssFloors : [];

        for (let i = 0; i < total; i++) {
            if (this.isAbyssFloorUnlocked(i) && !seenFloors.includes(i)) {
                return true;
            }
        }
        return false;
    }

    markAllAbyssFloorsAsSeen() {
        const isCSharp = (this.state && this.state.worldId === 'csharp_unity') ||
                         (typeof authManager !== 'undefined' && authManager.userData && authManager.userData.worldId === 'csharp_unity');
        const total = isCSharp ? 38 : 16;
        if (!Array.isArray(this.state.seenAbyssFloors)) {
            this.state.seenAbyssFloors = [];
        }

        let changed = false;
        for (let i = 0; i < total; i++) {
            if (this.isAbyssFloorUnlocked(i) && !this.state.seenAbyssFloors.includes(i)) {
                this.state.seenAbyssFloors.push(i);
                changed = true;
            }
        }
        return changed;
    }

    destroyArtifact(artifactId) {
        if (!artifactId) return { success: false, reason: 'ID inválido.' };

        // Verifica se está equipado em algum avatar
        const equippedIn = this.isArtifactEquipped(artifactId);
        if (equippedIn) {
            return { success: false, reason: 'Desequipe o artefato antes de destruí-lo.' };
        }

        const idx = this.state.artifacts.findIndex(a => a.id === artifactId);
        if (idx === -1) return { success: false, reason: 'Artefato não encontrado.' };

        const removed = this.state.artifacts.splice(idx, 1)[0];
        this.save();
        return { success: true, removed };
    }

    /**
     * Transmuta e aprimora um artefato alvo consumindo materiais
     * @param {string} targetId ID do artefato a ser aprimorado
     * @param {string[]} materialIds IDs dos artefatos a serem consumidos
     */
    transmuteArtifact(targetId, materialIds = []) {
        if (!targetId || !Array.isArray(materialIds) || materialIds.length === 0) {
            return { success: false, reason: 'Nenhum material selecionado para a transmutação.' };
        }

        const target = this.getArtifactById(targetId);
        if (!target) return { success: false, reason: 'Artefato alvo não encontrado.' };

        // Valida se o alvo já atingiu o nível máximo
        const maxLevel = (typeof ArtifactsManager !== 'undefined') ? ArtifactsManager.getMaxLevel(target.stars) : 16;
        if ((target.level || 0) >= maxLevel) {
            return { success: false, reason: 'Este artefato já atingiu seu potencial máximo de aprimoramento.' };
        }

        // Valida materiais
        const materials = [];
        for (const matId of materialIds) {
            if (matId === targetId) {
                return { success: false, reason: 'O artefato principal não pode ser consumido por si mesmo.' };
            }
            const mat = this.getArtifactById(matId);
            if (!mat) {
                return { success: false, reason: `Material ${matId} não encontrado no inventário.` };
            }
            if (this.isArtifactEquipped(matId)) {
                return { success: false, reason: `O artefato "${mat.name}" está equipado em um avatar e não pode ser consumido.` };
            }
            materials.push(mat);
        }

        // Calcula a prévia e o custo
        const preview = (typeof ArtifactsManager !== 'undefined')
            ? ArtifactsManager.previewTransmutation(target, materials)
            : null;

        if (!preview) return { success: false, reason: 'Falha ao calcular a prévia de transmutação.' };

        // Verifica custo em tokens do jogador
        const currentTokens = this.getTokens();
        if (currentTokens < preview.totalTokenCost) {
            return {
                success: false,
                reason: `Tokens insuficientes. Necessário: ${preview.totalTokenCost} Tokens (Disponível: ${currentTokens}).`
            };
        }

        // 1. Deduz os tokens
        if (preview.totalTokenCost > 0) {
            this.state.tokens = Math.max(0, currentTokens - preview.totalTokenCost);
        }

        // 2. Remove os materiais consumidos do inventário
        materialIds.forEach(id => {
            const idx = this.state.artifacts.findIndex(a => a.id === id);
            if (idx !== -1) {
                this.state.artifacts.splice(idx, 1);
            }
        });

        // 3. Atualiza o artefato alvo de forma atômica
        if (target.baseValue === undefined || target.baseValue === null) {
            target.baseValue = target.value;
        }
        target.level = preview.newLevel;
        target.xp = preview.newXp;
        target.value = preview.newValue;
        target.displayValue = preview.newDisplay;

        // Aprimora os substatus proporcionalmente ao novo nível
        if (Array.isArray(target.substats) && target.substats.length > 0) {
            target.substats.forEach(sub => {
                if (sub.baseValue === undefined || sub.baseValue === null) {
                    sub.baseValue = sub.value;
                }
                const newSubVal = (typeof ArtifactsManager !== 'undefined')
                    ? ArtifactsManager.calcEnhancedValue(sub.baseValue, target.level, sub.isPercent)
                    : sub.baseValue;
                sub.value = newSubVal;
                const statLabel = (sub.statType || '').toUpperCase();
                sub.displayValue = sub.isPercent ? `+${newSubVal}% ${statLabel}` : `+${newSubVal} ${statLabel}`;
            });
        }

        target.lastEnhancedAt = Date.now();

        this.save();
        return {
            success: true,
            target,
            consumedCount: materials.length,
            levelsGained: preview.levelsGained,
            oldLevel: preview.currentLevel,
            newLevel: preview.newLevel,
            tokenCost: preview.totalTokenCost,
            newValue: preview.newValue,
            displayValue: preview.newDisplay,
            substats: target.substats || []
        };
    }

    isArtifactEquipped(artifactId) {
        if (!this.state.avatarArtifacts) return null;
        for (const [avId, slots] of Object.entries(this.state.avatarArtifacts)) {
            if (slots && Object.values(slots).includes(artifactId)) {
                return avId;
            }
        }
        return null;
    }

    getEquippedArtifacts(avatarId) {
        if (!this.state.avatarArtifacts || !this.state.avatarArtifacts[avatarId]) {
            return { crown: null, chalice: null, ring: null, anklet: null };
        }
        const slots = this.state.avatarArtifacts[avatarId];
        return {
            crown: slots.crown ? this.getArtifactById(slots.crown) : null,
            chalice: slots.chalice ? this.getArtifactById(slots.chalice) : null,
            ring: slots.ring ? this.getArtifactById(slots.ring) : null,
            anklet: slots.anklet ? this.getArtifactById(slots.anklet) : null
        };
    }

    equipArtifact(avatarId, artifactId) {
        const artifact = this.getArtifactById(artifactId);
        if (!artifact) return { success: false, reason: 'Artefato não encontrado.' };

        const slot = artifact.type; // 'crown', 'chalice', 'ring', 'anklet'
        if (!['crown', 'chalice', 'ring', 'anklet'].includes(slot)) {
            return { success: false, reason: 'Tipo de slot inválido.' };
        }

        // Se este artefato estiver equipado em outro avatar, desequipa de lá
        const currentAv = this.isArtifactEquipped(artifactId);
        if (currentAv && currentAv !== avatarId && this.state.avatarArtifacts[currentAv]) {
            delete this.state.avatarArtifacts[currentAv][slot];
        }

        if (!this.state.avatarArtifacts) this.state.avatarArtifacts = {};
        if (!this.state.avatarArtifacts[avatarId]) {
            this.state.avatarArtifacts[avatarId] = {};
        }

        this.state.avatarArtifacts[avatarId][slot] = artifactId;
        this.save();
        return { success: true, slot, artifact };
    }

    unequipArtifact(avatarId, slot) {
        if (!this.state.avatarArtifacts || !this.state.avatarArtifacts[avatarId]) {
            return { success: true };
        }
        if (this.state.avatarArtifacts[avatarId][slot]) {
            delete this.state.avatarArtifacts[avatarId][slot];
            this.save();
        }
        return { success: true };
    }

    getAvatarArtifactBonuses(avatarId) {
        const equipped = this.getEquippedArtifacts(avatarId);
        const bonuses = {
            hp_flat: 0,
            hp_pct: 0,
            atk_flat: 0,
            atk_pct: 0,
            def_flat: 0,
            def_pct: 0,
            spd_flat: 0,
            spd_pct: 0
        };

        Object.values(equipped).forEach(art => {
            if (!art) return;

            // 1. Atributo primário
            const primKey = `${art.statType}_${art.isPercent ? 'pct' : 'flat'}`;
            if (bonuses[primKey] !== undefined) {
                bonuses[primKey] += Number(art.value) || 0;
            }

            // 2. Substatus secundários
            if (Array.isArray(art.substats)) {
                art.substats.forEach(sub => {
                    if (!sub || !sub.statType) return;
                    const subKey = `${sub.statType}_${sub.isPercent ? 'pct' : 'flat'}`;
                    if (bonuses[subKey] !== undefined) {
                        bonuses[subKey] += Number(sub.value) || 0;
                    }
                });
            }
        });

        // Se o título boss_ch14 (Arquiteto de Estruturas) estiver ativo, amplifica em +10% os atributos de artefatos
        const bossBonuses = this.getBossSkillsBonuses();
        if (bossBonuses && bossBonuses.artifactMultiplierPct > 0) {
            const mult = 1 + (bossBonuses.artifactMultiplierPct / 100);
            bonuses.hp_flat = Math.round(bonuses.hp_flat * mult);
            bonuses.hp_pct = Math.round(bonuses.hp_pct * mult);
            bonuses.atk_flat = Math.round(bonuses.atk_flat * mult);
            bonuses.atk_pct = Math.round(bonuses.atk_pct * mult);
            bonuses.def_flat = Math.round(bonuses.def_flat * mult);
            bonuses.def_pct = Math.round(bonuses.def_pct * mult);
            bonuses.spd_flat = Math.round(bonuses.spd_flat * mult);
            bonuses.spd_pct = Math.round(bonuses.spd_pct * mult);
        }

        return bonuses;
    }

    /**
     * Retorna os bônus passivos agregados dos títulos da Boss Raid despertados
     */
    getBossSkillsBonuses() {
        if (typeof BossSkillsManager !== 'undefined' && typeof BossSkillsManager.calculateActiveBonuses === 'function') {
            return BossSkillsManager.calculateActiveBonuses(this.state.bossesDefeated || {});
        }
        return {
            hp_flat: 0, atk_pct: 0, def_pct: 0, spd_flat: 0,
            artifactMultiplierPct: 0, abyssTimeBonus: 0, abyssFloorTokensBonus: 0,
            pvpDefPct: 0, pvpRenomeBonus: 0, raidDefPct: 0, raidCritChancePct: 0,
            soloActionDamagePct: 0, partyXpMultiplier: 1.0, bossAoeMitigationPct: 0,
            raidSupportHealPct: 0, bossEncounterAtkPct: 0, bossEncounterDefPct: 0,
            raidTurnTimeBonus: 0, universalXpPct: 0, universalTokensPct: 0,
            unlockedCount: 0, totalSkills: 16
        };
    }


    // ─── TOKENS (MOEDA OFICIAL DA GUILDA) ───
    getTokens() {
        if (typeof authManager !== 'undefined' && (authManager.isTeacher() || authManager.isAdmin())) {
            if (this.state.tokens === undefined || this.state.tokens === null) {
                this.state.tokens = 9999;
            }
        }
        return this.state.tokens !== undefined ? this.state.tokens : 0;
    }

    addTokens(amount) {
        const val = Math.max(0, Number(amount) || 0);
        this.state.tokens = (this.state.tokens !== undefined ? this.state.tokens : 0) + val;
        this.save();
        return this.state.tokens;
    }

    spendTokens(amount) {
        const val = Math.max(0, Number(amount) || 0);
        const current = this.state.tokens !== undefined ? this.state.tokens : 0;
        if (current < val) return false;
        this.state.tokens = current - val;
        this.save();
        return true;
    }

    // ─── UNLOCKED HINTS PERSISTENCE ───
    isHintUnlocked(actId, hintIdx) {
        if (!this.state.unlockedHints) return false;
        if (!this.state.unlockedHints[actId]) return false;
        return !!this.state.unlockedHints[actId][hintIdx];
    }

    unlockHint(actId, hintIdx) {
        if (!this.state.unlockedHints) {
            this.state.unlockedHints = {};
        }
        if (!this.state.unlockedHints[actId]) {
            this.state.unlockedHints[actId] = [false, false, false];
        }
        this.state.unlockedHints[actId][hintIdx] = true;
        this.save();
        return true;
    }

    // ─── STREAK DIÁRIO SEGURO (ANTI-BURLA DE DATA) ───
    getStreak() {
        if (!this.state.streak) {
            this.state.streak = { current: 0, best: 0, lastActivityDate: null, history: {}, freezes: 0 };
        }
        return this.state.streak;
    }

    updateDailyStreak() {
        if (!this.state.streak) {
            this.state.streak = { current: 0, best: 0, lastActivityDate: null, history: {}, freezes: 0 };
        }

        const now = new Date();
        const todayStr = now.toISOString().split('T')[0]; // Formato YYYY-MM-DD
        const lastDateStr = this.state.streak.lastActivityDate;

        if (!lastDateStr) {
            // Primeiro dia de atividade
            this.state.streak.current = 1;
            this.state.streak.best = Math.max(this.state.streak.best || 0, 1);
            this.state.streak.lastActivityDate = todayStr;
            this.state.streak.history[todayStr] = true;
            this.addTokens(15); // Recompensa primeiro dia
            this.save();
            return { updated: true, streak: 1, bonusTokens: 15 };
        }

        if (lastDateStr === todayStr) {
            // Já realizou atividade hoje (não incrementa novamente no mesmo dia)
            return { updated: false, streak: this.state.streak.current, bonusTokens: 0 };
        }

        const lastDate = new Date(lastDateStr + 'T00:00:00');
        const todayDate = new Date(todayStr + 'T00:00:00');
        const diffTime = todayDate.getTime() - lastDate.getTime();
        const diffDays = Math.round(diffTime / (1000 * 3600 * 24));

        if (diffDays === 1) {
            // Dia consecutivo perfeito
            this.state.streak.current = (this.state.streak.current || 0) + 1;
            this.state.streak.best = Math.max(this.state.streak.best || 0, this.state.streak.current);
            this.state.streak.lastActivityDate = todayStr;
            this.state.streak.history[todayStr] = true;
            
            // Bônus progressivo por ofensiva
            let bonus = 10 + Math.min(40, this.state.streak.current * 2);

            // Otaku Chan (19): Hiperfoco - aumenta o bônus em +0.2x a cada 5 dias consecutivos
            if (typeof getAvatarSkillBonus === 'function') {
                const streakMultStep = getAvatarSkillBonus('streak_mult_boost');
                if (streakMultStep > 0 && this.state.streak.current >= 5) {
                    const streakTier = Math.floor(this.state.streak.current / 5);
                    const multiplier = 1 + (streakTier * streakMultStep);
                    const boostedBonus = Math.round(bonus * multiplier);
                    if (boostedBonus > bonus && typeof notifyAvatarSkillTrigger === 'function') {
                        notifyAvatarSkillTrigger(`+${boostedBonus - bonus} Tokens Hiperfoco`);
                    }
                    bonus = boostedBonus;
                }
            }

            this.addTokens(bonus);
            this.save();
            return { updated: true, streak: this.state.streak.current, bonusTokens: bonus };
        } else if (diffDays > 1) {
            // Sakura Coder (14): Pétalas da Calma - protege a ofensiva contra 1 dia de ausência na semana
            let protectedBySakura = false;
            if (diffDays === 2 && typeof getAvatarSkillBonus === 'function' && getAvatarSkillBonus('streak_shield') > 0) {
                const currentWeek = Math.floor(now.getTime() / (1000 * 3600 * 24 * 7));
                if (this.state.streak.sakuraProtectedWeek !== currentWeek) {
                    this.state.streak.sakuraProtectedWeek = currentWeek;
                    protectedBySakura = true;
                    if (typeof notifyAvatarSkillTrigger === 'function') {
                        notifyAvatarSkillTrigger('Ofensiva Protegida');
                    }
                }
            }

            if (protectedBySakura) {
                this.state.streak.lastActivityDate = todayStr;
                this.state.streak.history[todayStr] = true;
                this.save();
                return { updated: true, streak: this.state.streak.current, bonusTokens: 0, protectedByFreeze: true };
            } else if ((this.state.streak.freezes || 0) > 0) {
                // Perdeu um ou mais dias — checa se possui freeze
                this.state.streak.freezes--;
                this.state.streak.lastActivityDate = todayStr;
                this.state.streak.history[todayStr] = true;
                this.save();
                return { updated: true, streak: this.state.streak.current, bonusTokens: 0, protectedByFreeze: true };
            } else {
                // Reinicia a ofensiva para 1
                this.state.streak.current = 1;
                this.state.streak.lastActivityDate = todayStr;
                this.state.streak.history[todayStr] = true;
                this.addTokens(10);
                this.save();
                return { updated: true, streak: 1, bonusTokens: 10, reset: true };
            }
        }

        return { updated: false, streak: this.state.streak.current, bonusTokens: 0 };
    }

    // ─── RESGATE NA LOJA (LIMITES: 12 FALTAS, 4.0 PONTOS EXTRAS) ───
    redeemShopReward(rewardType, cost, amountValue = 1) {
        if (!this.state.redeemedRewards) {
            this.state.redeemedRewards = { absences: 0, extraPoints: 0.0, history: [] };
        }

        if (rewardType === 'absence') {
            const current = this.state.redeemedRewards.absences || 0;
            if (current + amountValue > 12) {
                throw new Error('Limite máximo de 12 Abonos de Falta no semestre atingido!');
            }
            if (!this.spendTokens(cost)) {
                throw new Error('Tokens insuficientes!');
            }
            this.state.redeemedRewards.absences += amountValue;
            this.state.redeemedRewards.history.push({
                type: 'absence',
                name: 'Pergaminho de Justificativa (Abono de Falta)',
                amount: amountValue,
                cost: cost,
                date: new Date().toISOString()
            });
            this.save();
            return { success: true, total: this.state.redeemedRewards.absences, max: 12 };
        } else if (rewardType === 'extra_point') {
            const isCSharp = (this.state && this.state.worldId === 'csharp_unity') ||
                             (typeof authManager !== 'undefined' && authManager.userData && authManager.userData.worldId === 'csharp_unity');
            const crystalConfig = (typeof app !== 'undefined' && app.getCrystalRewardsConfig)
                ? app.getCrystalRewardsConfig()
                : { shop: 1, lastAbyss: 1, tournament: 4, lastBoss: 2, pvp: 2 };

            const shopCrystals = isCSharp ? (crystalConfig.shop ?? 1) : 3;
            const maxShopPts = Math.round(shopCrystals * 0.5 * 10) / 10;

            // Histórico de pontos conquistados especificamente na loja
            const shopHistory = (this.state.redeemedRewards.history || []).filter(h => h.type === 'extra_point' && h.source !== 'abyss' && h.source !== 'pvp' && h.source !== 'boss' && h.source !== 'tournament');
            const currentShopPoints = shopHistory.reduce((sum, h) => sum + (h.amount || 0), 0);

            if (currentShopPoints + amountValue > maxShopPts + 0.01) {
                throw new Error(`Limite semestral de ${maxShopPts.toFixed(1)} Pontos Extras (${shopCrystals} ${shopCrystals === 1 ? 'Cristal' : 'Cristais'}) na Loja atingido!`);
            }
            if (!this.spendTokens(cost)) {
                throw new Error('Tokens insuficientes!');
            }
            const currentTotal = this.state.redeemedRewards.extraPoints || 0.0;
            this.state.redeemedRewards.extraPoints = Math.round((currentTotal + amountValue) * 10) / 10;
            this.state.redeemedRewards.history.push({
                type: 'extra_point',
                name: 'Cristal de Ascensão Acadêmica (Mercado da Guilda)',
                source: 'shop',
                amount: amountValue,
                cost: cost,
                date: new Date().toISOString()
            });
            this.save();
            return { success: true, total: this.state.redeemedRewards.extraPoints, max: maxShopPts };
        } else if (rewardType === 'streak_freeze') {
            if ((this.state.streak.freezes || 0) >= 2) {
                throw new Error('Você já possui o limite máximo de 2 Escudos de Streak guardados.');
            }
            if (!this.spendTokens(cost)) {
                throw new Error('Tokens insuficientes!');
            }
            this.state.streak.freezes = (this.state.streak.freezes || 0) + 1;
            this.save();
            return { success: true, freezes: this.state.streak.freezes };
        } else if (rewardType === 'raid_potion') {
            if (!this.state.raidInventory) {
                this.state.raidInventory = { soloPotions: 0, groupPotions: 0 };
            }
            if ((this.state.raidInventory.soloPotions || 0) >= 10) {
                throw new Error('Você já atingiu o limite de 10 Poções Individuais da Raid.');
            }
            if (!this.spendTokens(cost)) {
                throw new Error('Tokens insuficientes!');
            }
            this.state.raidInventory.soloPotions = (this.state.raidInventory.soloPotions || 0) + 1;
            this.save();
            return { success: true, total: this.state.raidInventory.soloPotions, max: 10 };
        } else if (rewardType === 'raid_group_potion') {
            if (!this.state.raidInventory) {
                this.state.raidInventory = { soloPotions: 0, groupPotions: 0 };
            }
            if ((this.state.raidInventory.groupPotions || 0) >= 5) {
                throw new Error('Você já atingiu o limite de 5 Elixires Coletivos da Raid.');
            }
            if (!this.spendTokens(cost)) {
                throw new Error('Tokens insuficientes!');
            }
            this.state.raidInventory.groupPotions = (this.state.raidInventory.groupPotions || 0) + 1;
            this.save();
            return { success: true, total: this.state.raidInventory.groupPotions, max: 5 };
        }

        throw new Error('Tipo de recompensa desconhecido.');
    }

    // ─── RESGATE DE RECOMPENSAS DE ELO PVP ───
    claimPvPTierReward(tierName) {
        if (typeof PVP_TIERS === 'undefined') {
            throw new Error('Configuração de elos do PVP indisponível.');
        }

        const tier = PVP_TIERS.find(t => t.name === tierName);
        if (!tier) {
            throw new Error(`Elo "${tierName}" não encontrado.`);
        }

        const currentRenome = this.state.renome !== undefined ? this.state.renome : 0;
        if (currentRenome < tier.minRenome) {
            throw new Error(`Renome insuficiente! Você precisa de ${tier.minRenome} de Renome para desbloquear as recompensas de ${tier.name}.`);
        }

        if (!this.state.pvpTierRewardsClaimed) {
            this.state.pvpTierRewardsClaimed = {};
        }

        if (this.state.pvpTierRewardsClaimed[tier.name]) {
            throw new Error(`Você já resgatou as recompensas do elo ${tier.name}!`);
        }

        // Concede XP e Tokens
        const xp = tier.rewardXP || 0;
        const tokens = tier.rewardTokens || 0;
        if (xp > 0) this.addXP(xp);
        if (tokens > 0) this.addTokens(tokens);

        let grantedCrystal = false;
        let crystalCountAwarded = 0;
        // Se for o último elo (Legendary CodeMancer), concede Cristais de Ascensão configurados
        if (tier.grantAscensionCrystal) {
            if (!this.state.redeemedRewards) {
                this.state.redeemedRewards = { absences: 0, extraPoints: 0.0, history: [] };
            }
            const isCSharp = (this.state && this.state.worldId === 'csharp_unity') ||
                             (typeof authManager !== 'undefined' && authManager.userData && authManager.userData.worldId === 'csharp_unity');
            const crystalConfig = (typeof app !== 'undefined' && app.getCrystalRewardsConfig)
                ? app.getCrystalRewardsConfig()
                : { shop: 1, lastAbyss: 1, tournament: 4, lastBoss: 2, pvp: 2 };

            const numCrystals = isCSharp ? (crystalConfig.pvp ?? 2) : 1;
            const pointsToAdd = Math.round(numCrystals * 0.5 * 10) / 10;

            if (pointsToAdd > 0) {
                const currentPoints = this.state.redeemedRewards.extraPoints || 0.0;
                const newPoints = Math.round((currentPoints + pointsToAdd) * 10) / 10;
                this.state.redeemedRewards.extraPoints = newPoints;
                this.state.redeemedRewards.history.push({
                    type: 'extra_point',
                    name: `Cristal de Ascensão Lendário (${numCrystals}x Recompensa de Elo PVP)`,
                    source: 'pvp',
                    amount: pointsToAdd,
                    crystals: numCrystals,
                    cost: 0,
                    date: new Date().toISOString()
                });
                grantedCrystal = true;
                crystalCountAwarded = numCrystals;
            }
        }

        this.state.pvpTierRewardsClaimed[tier.name] = true;
        this.save();

        return {
            success: true,
            tier: tier.name,
            xp,
            tokens,
            grantedCrystal,
            totalExtraPoints: this.state.redeemedRewards ? this.state.redeemedRewards.extraPoints : 0
        };
    }

    // ─── STATISTICS ───
    incrementStat(stat) {
        if (this.state.stats[stat] !== undefined) {
            this.state.stats[stat]++;
            this.save();
        }
    }

    getStats() { return this.state.stats; }

    getGuildPower() {
        let total = (typeof GUILD_SYSTEMS !== 'undefined') ? GUILD_SYSTEMS.length : 16;
        let unlocked = Object.values(this.state.systems).filter(s => s).length;
        return Math.round((unlocked / total) * 100);
    }

    // ─── CHAPTERS ───
    isChapterUnlocked(chapterId) {
        // Chapter 0 is unlocked by default for new players
        if (chapterId === 0) return true;
        // Check admin-controlled unlocks
        const unlocks = this.state.chapterUnlocks || [0];
        if (unlocks.includes(chapterId)) return true;
        // Fallback: unlocked if previous chapter completed
        return this.isChapterCompleted(chapterId - 1);
    }

    isChapterCompleted(chapterId) {
        return this.state.chapters[chapterId] && this.state.chapters[chapterId].completed;
    }

    getChapterProgress(chapterId) {
        if (!this.state.chapters[chapterId]) return 0;
        let ch = this.state.chapters[chapterId];
        const isCSharp = this.state.worldId === 'csharp_unity';
        const activeList = (isCSharp && typeof CSHARP_CHAPTERS !== 'undefined') ? CSHARP_CHAPTERS : (typeof CHAPTERS !== 'undefined' ? CHAPTERS : []);
        const chData = activeList.find(c => c.id === chapterId);
        const actCount = (chData && chData.activities) ? chData.activities.length : 3;

        let steps = ["story", "concept", "example", "experiment", "tutorial"];
        for (let a = 1; a <= actCount; a++) {
            steps.push(`act${a}`);
        }
        let completed = steps.filter(s => ch[s]).length;
        return completed;
    }

    getChapterTotalSteps(chapterId = null) {
        if (chapterId !== null && chapterId !== undefined) {
            const isCSharp = this.state && this.state.worldId === 'csharp_unity';
            const activeList = (isCSharp && typeof CSHARP_CHAPTERS !== 'undefined') ? CSHARP_CHAPTERS : (typeof CHAPTERS !== 'undefined' ? CHAPTERS : []);
            const chData = activeList.find(c => c.id === chapterId);
            if (chData && chData.activities) {
                return 5 + chData.activities.length;
            }
        }
        return 8;
    }

    completeChapterStep(chapterId, step) {
        if (!this.state.chapters[chapterId]) {
            this.state.chapters[chapterId] = { completed: false };
        }
        this.state.chapters[chapterId][step] = true;
        this.save();
    }

    completeChapter(chapterId) {
        if (!this.state.chapters[chapterId]) {
            this.state.chapters[chapterId] = {};
        }
        this.state.chapters[chapterId].completed = true;
        this.completeChapterStep(chapterId, "reward");
        this.unlockSystem(chapterId);
        this.save();
        if (typeof authManager !== 'undefined' && authManager.isSignedIn()) {
            authManager.createProgressSnapshot(`chapter_complete_${chapterId}`, this.state).catch(() => {});
        }
    }

    // ─── SYSTEMS ───
    unlockSystem(chapterId) {
        if (typeof GUILD_SYSTEMS !== 'undefined') {
            let system = GUILD_SYSTEMS.find(s => s.chapter === chapterId);
            if (system) {
                this.state.systems[system.id] = true;
                this.save();
            }
        }
    }

    isSystemUnlocked(systemId) {
        return !!this.state.systems[systemId];
    }

    getUnlockedSystemsCount() {
        return Object.values(this.state.systems).filter(s => s).length;
    }

    getCompletedChaptersCount() {
        return Object.values(this.state.chapters).filter(c => c && c.completed).length;
    }

    // ─── ABYSS METHODS (O ABISMO DO CÓDIGO) ───
    getCurrentAbyssSeasonCycle(date = new Date()) {
        const cycleDays = 15;
        const startOfYear = new Date(date.getFullYear(), 0, 1);
        const dayOfYear = Math.floor((date - startOfYear) / (1000 * 60 * 60 * 24));
        const cycleIndex = Math.floor(dayOfYear / cycleDays);
        return `${date.getFullYear()}_c${cycleIndex}`;
    }

    checkAbyssSeasonReset() {
        if (!this.state) return false;
        const currentCycle = this.getCurrentAbyssSeasonCycle();
        if (!this.state.abyss || typeof this.state.abyss !== 'object') {
            this.state.abyss = { completedChambers: {}, claimedRewards: {}, seasonCycle: currentCycle };
            return true;
        }
        if (!this.state.abyss.completedChambers || typeof this.state.abyss.completedChambers !== 'object') {
            this.state.abyss.completedChambers = {};
        }
        if (!this.state.abyss.claimedRewards || typeof this.state.abyss.claimedRewards !== 'object') {
            this.state.abyss.claimedRewards = {};
        }

        const storedCycle = this.state.abyss.seasonCycle;
        if (storedCycle !== currentCycle) {
            console.log(`[Abyss] Novo ciclo quinzenal detectado (${storedCycle} -> ${currentCycle}). Resetando progresso do Abismo.`);
            this.state.abyss.completedChambers = {};
            this.state.abyss.claimedRewards = {};
            this.state.abyss.seasonCycle = currentCycle;
            this.state.abyss.lastResetAt = new Date().toISOString();
            this.save();
            if (typeof this.saveToCloud === 'function') {
                this.saveToCloud(true);
            }
            return true;
        }
        return false;
    }

    isAbyssFloorUnlocked(chapterId) {
        // Regra estrita: Só desbloqueia o Andar N se o aluno tiver concluído o Capítulo N
        return !!(this.state.chapters && this.state.chapters[chapterId] && this.state.chapters[chapterId].completed);
    }

    getAbyssFloorProgress(chapterId) {
        this.checkAbyssSeasonReset();
        if (!this.state.abyss) this.state.abyss = { completedChambers: {}, claimedRewards: {}, seasonCycle: this.getCurrentAbyssSeasonCycle() };
        const isCSharp = (this.state && this.state.worldId === 'csharp_unity') ||
                         (typeof authManager !== 'undefined' && authManager.userData && authManager.userData.worldId === 'csharp_unity');
        
        let quests = [];
        if (isCSharp) {
            const csFloors = typeof CSHARP_SIDE_QUESTS !== 'undefined' ? CSHARP_SIDE_QUESTS : {};
            const key = String(chapterId).startsWith('csharp_ch') ? String(chapterId) : `csharp_ch${chapterId}`;
            quests = csFloors[key] || csFloors[chapterId] || [];
        } else {
            quests = (typeof SIDE_QUESTS !== 'undefined' && SIDE_QUESTS[chapterId]) || [];
        }

        if (quests.length === 0) return { total: 5, completed: 0, isAllDone: false, claimed: false };

        let done = 0;
        quests.forEach(q => {
            if (this.state.abyss.completedChambers && this.state.abyss.completedChambers[q.id]) {
                done++;
            }
        });

        const claimed = !!(this.state.abyss.claimedRewards && this.state.abyss.claimedRewards[chapterId]);
        return {
            total: quests.length,
            completed: done,
            isAllDone: done >= quests.length,
            claimed: claimed
        };
    }

    completeAbyssChamber(chamberId, xpReward = 20, tokenReward = 10) {
        if (!this.state.abyss) this.state.abyss = { completedChambers: {}, claimedRewards: {} };
        if (!this.state.abyss.completedChambers) this.state.abyss.completedChambers = {};

        const alreadyDone = !!this.state.abyss.completedChambers[chamberId];
        this.state.abyss.completedChambers[chamberId] = true;

        if (!alreadyDone) {
            this.addXP(xpReward);
            this.addTokens(tokenReward);
            if (this.state.stats) this.state.stats.activitiesCompleted = (this.state.stats.activitiesCompleted || 0) + 1;
        }
        this.save();
        return { success: true, firstTime: !alreadyDone, xpGained: alreadyDone ? 0 : xpReward, tokensGained: alreadyDone ? 0 : tokenReward };
    }

    claimAbyssFloorReward(chapterId) {
        const prog = this.getAbyssFloorProgress(chapterId);
        if (!prog.isAllDone) {
            throw new Error("Você precisa concluir todas as 5 câmaras deste andar para resgatar o Baú.");
        }
        if (prog.claimed) {
            throw new Error("A recompensa deste andar já foi resgatada.");
        }

        if (!this.state.abyss.claimedRewards) this.state.abyss.claimedRewards = {};
        this.state.abyss.claimedRewards[chapterId] = true;

        let bonusXP = 100;
        let bonusTokens = 50;
        let bonusRenome = 10;

        // Subclasse Analyst Perk: Cálculo Preciso (an_precise_loot) concede +15% de Tokens nos Baús do Abismo
        const user = typeof authManager !== 'undefined' ? authManager.currentUser : null;
        if (this.hasSkill('an_precise_loot', user)) {
            bonusTokens = Math.round(bonusTokens * 1.15);
        }

        // Bônus Passivo de Boss Skill: boss_ch10 (Senhor do Terminador Nulo) concede +15 Tokens adicionais
        const bossSkills = this.getBossSkillsBonuses();
        if (bossSkills && bossSkills.abyssFloorTokensBonus > 0) {
            bonusTokens += bossSkills.abyssFloorTokensBonus;
        }

        // Loremaster (24): +10% universal em XP, Tokens e Renome
        if (typeof getAvatarSkillBonus === 'function') {
            const universalBoost = getAvatarSkillBonus('universal_boost');
            if (universalBoost > 0) {
                bonusXP = Math.round(bonusXP * (1 + universalBoost));
                bonusTokens = Math.round(bonusTokens * (1 + universalBoost));
                bonusRenome = Math.round(bonusRenome * (1 + universalBoost));
                if (typeof notifyAvatarSkillTrigger === 'function') {
                    notifyAvatarSkillTrigger('+10% Todos os Ganhos');
                }
            }
        }

        this.addXP(bonusXP);
        this.addTokens(bonusTokens);
        const curRenome = (this.state.renome !== undefined && this.state.renome !== null) ? this.state.renome : 80;
        this.state.renome = curRenome + bonusRenome;

        let bonusCrystals = 0;
        const isCSharp = (this.state && this.state.worldId === 'csharp_unity') ||
                         (typeof authManager !== 'undefined' && authManager.userData && authManager.userData.worldId === 'csharp_unity');
        
        // Se for o último andar do Abismo (Capítulo 37 no C#), concede os Cristais de Ascensão configurados
        const isLastAbyssFloor = isCSharp ? (Number(chapterId) === 37) : (Number(chapterId) === 15);
        if (isLastAbyssFloor) {
            const crystalConfig = (typeof app !== 'undefined' && app.getCrystalRewardsConfig)
                ? app.getCrystalRewardsConfig()
                : { shop: 1, lastAbyss: 1, tournament: 4, lastBoss: 2, pvp: 2 };
            
            bonusCrystals = isCSharp ? (crystalConfig.lastAbyss ?? 1) : 0;
            if (bonusCrystals > 0) {
                if (!this.state.redeemedRewards) {
                    this.state.redeemedRewards = { absences: 0, extraPoints: 0.0, history: [] };
                }
                const pointsToAdd = Math.round(bonusCrystals * 0.5 * 10) / 10;
                const currentPoints = this.state.redeemedRewards.extraPoints || 0.0;
                this.state.redeemedRewards.extraPoints = Math.round((currentPoints + pointsToAdd) * 10) / 10;
                this.state.redeemedRewards.history.push({
                    type: 'extra_point',
                    name: `Cristal de Ascensão do Pináculo (${bonusCrystals}x Último Andar do Abismo)`,
                    source: 'abyss',
                    chapterId: chapterId,
                    amount: pointsToAdd,
                    crystals: bonusCrystals,
                    cost: 0,
                    date: new Date().toISOString()
                });
            }
        }

        this.save();

        return {
            success: true,
            bonusXP,
            bonusTokens,
            bonusRenome,
            bonusCrystals
        };
    }

    // ─── TUTORIAL ───
    getTutorialStep(chapterId) {
        return this.state.tutorialStepsCompleted[chapterId] || 0;
    }

    completeTutorialStep(chapterId, step) {
        this.state.tutorialStepsCompleted[chapterId] = step + 1;
        this.save();
    }

    // ─── NAVIGATION ───
    setChapterUnlocks(unlocks) {
        this.state.chapterUnlocks = [0, 1, ...unlocks.filter(id => id !== 0 && id !== 1)];
        this.save();
    }

    getChapterUnlocks() {
        return this.state.chapterUnlocks || [0, 1];
    }

    setScreen(screen) {
        this.state.currentScreen = screen;
    }

    setCurrentChapter(chapterId) {
        this.state.currentChapter = chapterId;
        this.state.chapterStep = 0;
    }

    setCurrentActivity(activityIndex) {
        this.state.currentActivity = activityIndex;
    }

    // ─── FIRESTORE SYNC (AUTORIDADE MÁXIMA DA CONTA — SEM CACHE LOCAL) ───
    async loadFromCloud() {
        if (typeof authManager === 'undefined' || !authManager.isSignedIn()) {
            this._cloudLoaded = false;
            this._cloudUid = null;
            return false;
        }

        const uid = authManager.getCurrentUser()?.uid;
        if (!uid) {
            this._cloudLoaded = false;
            this._cloudUid = null;
            return false;
        }

        // Remove qualquer resquício legado de cache local deste usuário
        try { localStorage.removeItem(`gc_save_${uid}`); } catch (e) {}

        this._cloudLoaded = false;
        this._cloudUid = null;

        try {
            // Busca os dados mais atualizados diretamente do Firestore
            const cloudData = await authManager.loadProgress();
            
            const hasCloudProgress = cloudData && typeof cloudData === 'object' && (
                cloudData.initialized || 
                cloudData.introCompleted || 
                cloudData.onboardingCompleted || 
                (cloudData.chapters && Object.keys(cloudData.chapters).length > 0) || 
                (cloudData.abyss && Object.keys(cloudData.abyss.completedChambers || {}).length > 0) ||
                cloudData.level > 1 || 
                cloudData.xp > 0 || 
                cloudData.tokens > 0 ||
                (cloudData.unlockedAvatars && cloudData.unlockedAvatars.length > 1)
            );

            if (hasCloudProgress) {
                this.state = { ...this.getDefaultState(), ...this._sanitizeState(cloudData) };
                this.state.initialized = true;
                this.state.introCompleted = !!cloudData.introCompleted;
                this.state.onboardingCompleted = !!cloudData.onboardingCompleted;
                this._cloudLoaded = true;
                this._cloudUid = uid;
                return true;
            } else {
                // AUTO-HEAL INTELIGENTE: Verifica se existem snapshots de backup na subcoleção do usuário
                try {
                    const snapshots = await authManager.getProgressSnapshots(uid);
                    if (snapshots && snapshots.length > 0) {
                        const bestSnapshotMeta = snapshots.find(s => s.gameProgress && (s.level > 1 || s.xp > 0 || s.completedChaptersCount > 0)) || snapshots[0];
                        if (bestSnapshotMeta && bestSnapshotMeta.id) {
                            console.log('[Engine] Auto-Heal: Snapshot detectado para conta zerada. Restaurando:', bestSnapshotMeta.id);
                            const restored = await authManager.restoreProgressSnapshot(uid, bestSnapshotMeta.id);
                            if (restored && restored.success && restored.gameProgress) {
                                this.state = { ...this.getDefaultState(), ...this._sanitizeState(restored.gameProgress) };
                                this.state.initialized = true;
                                this._autoHealedInfo = {
                                    restoredLevel: restored.restoredLevel || this.state.level || 1,
                                    restoredChapters: restored.restoredChaptersCount || Object.keys(this.state.chapters || {}).length,
                                    snapshotDate: bestSnapshotMeta.createdAt || new Date(bestSnapshotMeta.createdTimestamp),
                                    trigger: bestSnapshotMeta.trigger
                                };
                                this._cloudLoaded = true;
                                this._cloudUid = uid;
                                return true;
                            }
                        }
                    }
                } catch (autoHealErr) {
                    console.warn('[Engine] Auto-Heal snapshot check notice:', autoHealErr);
                }

                // Conta nova sem progresso anterior confirmado pelo servidor
                this.state = this.getDefaultState();
                const userName = authManager.getDisplayName();
                if (userName) {
                    this.state.playerName = userName;
                }
                this._cloudLoaded = true;
                this._cloudUid = uid;
                return false;
            }
        } catch (e) {
            // Falha ao carregar do servidor: mantém _cloudLoaded = false para BLOQUEAR qualquer gravação que sobrescreveria a conta
            this._cloudLoaded = false;
            this._cloudUid = null;
            console.error('[Engine] Falha ao carregar progresso do Firestore. Gravações bloqueadas para evitar reset de conta:', e);
            return false;
        }
    }

    async saveToCloud(_immediate = true) {
        if (typeof authManager === 'undefined' || !authManager.isSignedIn()) return false;
        const uid = authManager.getCurrentUser()?.uid;
        if (!uid) return false;

        // Trava crítica de segurança: nunca grava no Firestore se o progresso do servidor ainda não foi carregado para este UID
        if (!this._cloudLoaded || this._cloudUid !== uid) {
            console.warn('[Engine] saveToCloud bloqueado: progresso do servidor ainda não carregado com segurança para este usuário.');
            return false;
        }

        // Se já há uma gravação em andamento, marca para enviar o estado mais recente assim que terminar (sem timers periódicos)
        if (this._saveInFlight) {
            this._savePending = true;
            return this._saveInFlight;
        }

        this._saveInFlight = (async () => {
            try {
                await authManager.saveProgress(this._sanitizeState(this.state));
                while (this._savePending && this._cloudLoaded && this._cloudUid === uid) {
                    this._savePending = false;
                    await authManager.saveProgress(this._sanitizeState(this.state));
                }
                return true;
            } catch (e) {
                console.warn('[Engine] Cloud save failed:', e);
                return false;
            } finally {
                this._saveInFlight = null;
            }
        })();

        return this._saveInFlight;
    }
}

if (typeof module !== 'undefined') {
    module.exports = { GameEngine };
}
if (typeof window !== 'undefined') {
    window.GameEngine = GameEngine;
}
