/* ═══════════════════════════════════════════════════════════════
   CODE LEVELER — Authentication & Guild Management Module
   Google, Email/Password, Multi-Guild Support, Teacher roles, Firestore sync
   ═══════════════════════════════════════════════════════════════ */

class AuthManager {
    constructor() {
        this.currentUser = null;
        this.userData = null;
        this.onAuthChange = null;
        this.currentSessionId = this._getOrCreateLocalSessionId();
        this._sessionUnsubscribe = null;
        this.onConcurrentSessionTerminated = null;
        this._lastServerProgress = {};
        this._lastLoadSucceeded = false;
        this._lastLoadUid = null;
    }

    _getOrCreateLocalSessionId() {
        let sid = sessionStorage.getItem('gc_active_session_id');
        if (!sid) {
            sid = 'sess_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
            sessionStorage.setItem('gc_active_session_id', sid);
        }
        return sid;
    }

    _generateNewSessionId() {
        const sid = 'sess_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
        this.currentSessionId = sid;
        sessionStorage.setItem('gc_active_session_id', sid);
        return sid;
    }

    getCurrentUser() {
        const u = this.currentUser || (typeof fbAuth !== 'undefined' ? fbAuth.currentUser : null);
        if (!u) return null;
        const self = this;
        return new Proxy(u, {
            get(target, prop) {
                if (prop === 'photoURL') {
                    return self.getPhotoURL();
                }
                const val = target[prop];
                return typeof val === 'function' ? val.bind(target) : val;
            }
        });
    }

    isSignedIn() {
        return !!this.getCurrentUser();
    }

    getRandomDefaultAvatar(isTeacher = false) {
        if (isTeacher) return 'assets/avatars/avatar_01.png';
        // Avatar inicial padrão para todos os novos alunos: Neon Coder (avatar_02.png)
        return 'assets/avatars/avatar_02.png';
    }

    init() {
        fbAuth.onAuthStateChanged(async (user) => {
            this.currentUser = user;
            if (user) {
                try {
                    await this.loadUserData();
                } catch(e) {}

                // Se o servidor C# encerrou e o usuário pertence ao Mundo C# (e não é Mestre/Professor), força logout imediato
                if (this._isCSharpExpiredForUser()) {
                    await this._forceLogoutCSharpUser(user.uid);
                    if (this.onAuthChange) this.onAuthChange(null);
                    return;
                }

                this._listenSessionValidity(user.uid);
            } else {
                this.userData = null;
                this._stopSessionListener();
            }
            if (this.onAuthChange) this.onAuthChange(user);
        });
    }

    isCSharpServerExpired() {
        const shutdownDate = new Date(2026, 9, 9, 12, 0, 0); // 09/10/2026 12:00:00 BRT
        return Date.now() >= shutdownDate.getTime();
    }

    _isCSharpExpiredForUser() {
        if (!this.currentUser) return false;
        const isMaster = (typeof this.isTeacher === 'function' && this.isTeacher()) || 
                         (typeof this.isAdmin === 'function' && this.isAdmin()) || 
                         (typeof this.isAdminEmail === 'function' && this.isAdminEmail(this.currentUser.email || this.userData?.email));
        if (isMaster) return false;

        const worldId = this.userData?.worldId || (typeof app !== 'undefined' && app.engine?.state?.worldId);
        if (worldId !== 'csharp_unity') return false;

        return this.isCSharpServerExpired();
    }

    async _forceLogoutCSharpUser(uid) {
        this._stopSessionListener();
        sessionStorage.removeItem('gc_active_session_id');
        this.currentSessionId = null;

        if (uid && typeof fbDB !== 'undefined') {
            try {
                await fbDB.collection('users').doc(uid).set({
                    activeSessionId: null,
                    csharpServerClosed: true
                }, { merge: true }).catch(() => {});
            } catch (e) {}
        }

        if (typeof app !== 'undefined' && typeof app.showCSharpFinalSummaryModal === 'function') {
            app.showCSharpFinalSummaryModal();
        }

        try {
            await fbAuth.signOut();
        } catch (e) {}

        this.currentUser = null;
        this.userData = null;
    }

    // ─── SESSION MANAGEMENT ───
    _stopSessionListener() {
        if (this._sessionUnsubscribe) {
            try { this._sessionUnsubscribe(); } catch (e) {}
            this._sessionUnsubscribe = null;
        }
    }

    async claimActiveSession(uid) {
        if (!uid || typeof fbDB === 'undefined') return;
        const sid = this.currentSessionId || this._generateNewSessionId();
        try {
            await fbDB.collection('users').doc(uid).set({
                activeSessionId: sid,
                lastLoginAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
        } catch (e) {
            console.warn('[Auth] claimActiveSession notice:', e);
        }
    }

    _listenSessionValidity(uid) {
        this._stopSessionListener();
        if (!uid || typeof fbDB === 'undefined') return;

        if (!this.currentSessionId) {
            this.currentSessionId = sessionStorage.getItem('gc_active_session_id') || this._generateNewSessionId();
        }

        // Listener seguro que sincroniza a sessão sem falso-positivos
        this._sessionUnsubscribe = fbDB.collection('users').doc(uid).onSnapshot({
            includeMetadataChanges: false
        }, (doc) => {
            if (!doc || !doc.exists || !this.currentUser) return;
            const data = doc.data();
            const remoteSessionId = data.activeSessionId;

            // Se ainda não existia session id remoto, registra o atual
            if (!remoteSessionId) {
                this.claimActiveSession(uid);
                return;
            }

            // Sincroniza sessão local se compatível
            if (!this.currentSessionId) {
                this.currentSessionId = remoteSessionId;
                sessionStorage.setItem('gc_active_session_id', remoteSessionId);
            }
        }, (err) => {
            console.warn('[Auth] Session monitor notice:', err);
        });
    }

    async _handleSessionKicked() {
        this._stopSessionListener();
        sessionStorage.removeItem('gc_active_session_id');
        this.currentSessionId = null;
        
        // Desloga o cliente local
        try {
            await fbAuth.signOut();
        } catch (e) {}

        this.currentUser = null;
        this.userData = null;

        if (typeof this.onConcurrentSessionTerminated === 'function') {
            this.onConcurrentSessionTerminated();
        } else if (typeof app !== 'undefined' && app.ui && typeof app.ui.showModal === 'function') {
            app.ui.showModal(
                'SESSÃO ENCERRADA',
                'Sua conta foi conectada em outro computador, navegador ou aba. Por segurança, esta sessão anterior foi desconectada automaticamente.',
                '🛡️',
                () => { window.location.reload(); }
            );
        } else {
            alert('Sua conta foi acessada em outro dispositivo. Esta sessão foi finalizada.');
            window.location.reload();
        }
    }

    async registerActiveSession(uid) {
        if (!uid || typeof fbDB === 'undefined') return;
        const sid = this._generateNewSessionId();
        try {
            await fbDB.collection('users').doc(uid).set({
                activeSessionId: sid,
                lastLoginAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
        } catch (e) {
            console.warn('[Auth] Could not register active session:', e);
        }
    }

    // ─── USER DATA (CARREGAMENTO DIRETO DO FIRESTORE, SEM CACHE LOCAL) ───
    async loadUserData() {
        if (!this.currentUser) return;
        const uid = this.currentUser.uid;

        try {
            const docPromise = fbDB.collection('users').doc(uid).get();
            const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000));
            const doc = await Promise.race([docPromise, timeoutPromise]);
            const isMaster = this.isAdminEmail(this.currentUser.email);

            if (doc && doc.exists) {
                const data = doc.data();
                this.userData = data;

                // Garante role: 'teacher' se for master email
                if (isMaster && this.userData.role !== 'teacher') {
                    this.userData.role = 'teacher';
                    fbDB.collection('users').doc(uid).set({ role: 'teacher' }, { merge: true }).catch(() => {});
                }

                // Define worldId se já existir no documento; se não existir, não força c_lang para permitir a seleção de mundo
                if (data.worldId) {
                    this.userData.worldId = data.worldId;
                }


                // Sincronização automática de guilda se for professor
                if (isMaster && (!this.userData.classCode || !this.userData.guildCode)) {
                    try {
                        const tGuilds = await this.getTeacherGuilds();
                        if (tGuilds && tGuilds.length > 0) {
                            const gCode = tGuilds[0].classCode || tGuilds[0].guildCode || tGuilds[0].id;
                            if (gCode) {
                                this.userData.classCode = gCode;
                                this.userData.guildCode = gCode;
                                fbDB.collection('users').doc(uid).update({ classCode: gCode, guildCode: gCode }).catch(() => {});
                            }
                        }
                    } catch (e) {
                        console.warn('[Auth] Guild auto-sync notice:', e);
                    }
                }
            } else if (isMaster) {
                // Cria/garante documento de perfil do professor via merge.
                // NUNCA incluir gameProgress aqui: o merge preserva qualquer progresso
                // existente mesmo que doc.exists tenha retornado false por falha de cache.
                const initialData = {
                    displayName: this.currentUser.displayName || 'Mestre Rennan',
                    email: this.currentUser.email,
                    photoURL: 'assets/avatars/avatar_01.png',
                    role: 'teacher',
                    classCode: '',
                    guildCode: '',
                    createdAt: firebase.firestore.FieldValue.serverTimestamp()
                    // gameProgress INTENCIONALMENTE AUSENTE:
                    // merge: true garante que progresso existente nunca é sobrescrito
                };
                try {
                    await fbDB.collection('users').doc(uid).set(initialData, { merge: true });
                    if (!this.userData) this.userData = initialData;
                    if (typeof swrCache !== 'undefined') swrCache.set(cacheKey, this.userData);
                } catch (e) {
                    console.warn('[Auth] Init user profile notice:', e);
                }
            }
        } catch (e) {
            console.warn('[Auth] Background sync user data notice:', e);
        }
    }

    // ─── ADMIN / TEACHER DETECTION ───
    isAdminEmail(email) {
        if (!email) return false;
        const clean = email.toLowerCase().trim();
        return clean === 'rennan.raffaele@unicap.br' || clean === 'rennancr93@gmail.com';
    }

    getRole() {
        if (this.isAdminEmail(this.currentUser?.email) || this.isAdminEmail(this.userData?.email)) {
            return 'teacher';
        }
        return this.userData?.role || 'student';
    }
    
    getClassCode() { 
        return this.userData?.classCode || this.userData?.guildCode || ''; 
    }

    async getEffectiveGuildCode() {
        let code = this.getClassCode();
        if (code) return code;
        if (this.isTeacher() && this.currentUser) {
            try {
                const guilds = await this.getTeacherGuilds();
                if (guilds && guilds.length > 0) {
                    const foundCode = guilds[0].classCode || guilds[0].guildCode || guilds[0].id || '';
                    if (foundCode) {
                        if (this.userData) {
                            this.userData.classCode = foundCode;
                            this.userData.guildCode = foundCode;
                        }
                        return foundCode;
                    }
                }
            } catch(e) {
                console.warn('[Auth] getEffectiveGuildCode error:', e);
            }
        }
        return '';
    }

    isTeacher() { return this.isAdminEmail(this.currentUser?.email) || this.getRole() === 'teacher'; }
    isAdmin() { return this.isAdminEmail(this.currentUser?.email) || this.getRole() === 'admin' || this.getRole() === 'teacher'; }

    // ─── EMAIL VALIDATION & FAKE / DISPOSABLE EMAIL BLOCKER ───
    validateEmailDomain(email) {
        if (!email || typeof email !== 'string') return { valid: false, reason: 'Email não informado.' };
        const cleanEmail = email.trim().toLowerCase();
        
        // Formato básico de email (RFC 5322 simplificado)
        const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
        if (!emailRegex.test(cleanEmail)) {
            return { valid: false, reason: 'Formato de email inválido.' };
        }

        const parts = cleanEmail.split('@');
        if (parts.length !== 2) return { valid: false, reason: 'Formato de email inválido.' };
        
        const localPart = parts[0];
        const domain = parts[1];

        // Bloqueia partes locais vazias ou com menos de 2 caracteres
        if (localPart.length < 2) {
            return { valid: false, reason: 'O email deve conter um identificador válido antes do @.' };
        }

        // TLD mínimo de 2 letras
        const domainParts = domain.split('.');
        const tld = domainParts[domainParts.length - 1];
        if (!tld || tld.length < 2 || !/^[a-z]+$/.test(tld)) {
            return { valid: false, reason: 'O domínio do email possui uma terminação inválida.' };
        }

        // Lista de domínios descartáveis, temporários, spam e falsos conhecidos
        const blockedDomains = new Set([
            'teste.com', 'teste.com.br', 'test.com', 'fake.com', 'fake.org', 'falso.com',
            'exemplo.com', 'example.com', 'example.org', 'example.net', 'asdf.com', 'qwerty.com',
            'tempmail.com', 'temp-mail.org', '10minutemail.com', '10minutemail.net', 'guerrillamail.com',
            'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com', 'sharklasers.com',
            'grr.la', 'mailinator.com', 'yopmail.com', 'yopmail.fr', 'yopmail.net', 'dispostable.com',
            'throwawaymail.com', 'trashmail.com', 'trashmail.net', 'getairmail.com', 'mohmal.com',
            'burnermail.io', 'mytemp.email', 'tempail.com', 'crazymailing.com', 'dropmail.me',
            'generator.email', 'inboxkitten.com', 'fakemailgenerator.com', 'emailondeck.com',
            'getnada.com', 'maildrop.cc', 'tempinbox.com', 'trashmail.org', 'spam4.me', 'bccto.me'
        ]);

        if (blockedDomains.has(domain)) {
            return { valid: false, reason: 'Provedores de email temporários ou descartáveis não são permitidos. Use um email legítimo.' };
        }

        return { valid: true };
    }

    // ─── EMAIL/PASSWORD REGISTRATION ───
    async registerWithEmail(email, password, displayName, guildCode) {
        const cleanEmail = (email || '').trim().toLowerCase();
        
        // Validação anti-fake email para novos cadastros (não afeta contas já existentes)
        const emailCheck = this.validateEmailDomain(cleanEmail);
        if (!emailCheck.valid) {
            const err = new Error(emailCheck.reason);
            err.code = 'auth/invalid-email-domain';
            throw err;
        }

        const cred = await fbAuth.createUserWithEmailAndPassword(cleanEmail, password);
        await cred.user.updateProfile({ displayName });
        
        const isMaster = this.isAdminEmail(cleanEmail);
        const role = isMaster ? 'teacher' : 'student';
        const cleanedGuildCode = (guildCode || '').trim().toUpperCase();
        const defaultAvatar = this.getRandomDefaultAvatar(isMaster);
        const sid = this._generateNewSessionId();

        const userData = {
            displayName, 
            email: cleanEmail,
            photoURL: defaultAvatar,
            role,
            classCode: cleanedGuildCode,
            guildCode: cleanedGuildCode,
            activeSessionId: sid,
            lastLoginAt: firebase.firestore.FieldValue.serverTimestamp(),
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
            gameProgress: null
        };
        await fbDB.collection('users').doc(cred.user.uid).set(userData);

        if (cleanedGuildCode && role === 'student') {
            try {
                const guildRef = fbDB.collection('classes').doc(cleanedGuildCode);
                const guildDoc = await guildRef.get();
                if (guildDoc.exists) {
                    const students = guildDoc.data().students || [];
                    if (!students.includes(cred.user.uid)) {
                        students.push(cred.user.uid);
                        await guildRef.update({ students });
                    }
                }
            } catch (e) {
                console.warn('[Auth] Could not link student to guild on registration:', e);
            }
        }

        this.userData = userData;
        this._listenSessionValidity(cred.user.uid);
        return cred.user;
    }

    // ─── EMAIL/PASSWORD LOGIN ───
    async loginWithEmail(email, password) {
        const cred = await fbAuth.signInWithEmailAndPassword(email, password);
        const sid = this._generateNewSessionId();

        try {
            const updates = {
                activeSessionId: sid,
                lastLoginAt: firebase.firestore.FieldValue.serverTimestamp()
            };
            if (this.isAdminEmail(cred.user?.email)) {
                updates.role = 'teacher';
            }
            await fbDB.collection('users').doc(cred.user.uid).set(updates, { merge: true });
            this._listenSessionValidity(cred.user.uid);
        } catch(e) {
            console.warn('[Auth] Login session sync notice:', e);
        }

        return cred.user;
    }

    // ─── FORGOT / RESET PASSWORD ───
    async sendPasswordReset(email) {
        if (!email || !email.trim()) throw new Error('Por favor, informe o seu email cadastrado.');
        await fbAuth.sendPasswordResetEmail(email.trim());
        return true;
    }

    // ─── GOOGLE SIGN-IN ───
    async loginWithGoogle() {
        const provider = new firebase.auth.GoogleAuthProvider();
        provider.addScope('email');
        const cred = await fbAuth.signInWithPopup(provider);
        const doc = await fbDB.collection('users').doc(cred.user.uid).get();
        const isMaster = this.isAdminEmail(cred.user.email);
        const defaultAvatar = this.getRandomDefaultAvatar(isMaster);
        const sid = this._generateNewSessionId();

        if (!doc.exists) {
            const role = isMaster ? 'teacher' : 'student';
            const userData = {
                displayName: cred.user.displayName || 'Jogador',
                email: cred.user.email,
                photoURL: defaultAvatar,
                role,
                classCode: '',
                guildCode: '',
                activeSessionId: sid,
                lastLoginAt: firebase.firestore.FieldValue.serverTimestamp(),
                createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                gameProgress: null
            };
            await fbDB.collection('users').doc(cred.user.uid).set(userData);
            this.userData = userData;
        } else {
            const currentData = doc.data();
            const updates = {
                activeSessionId: sid,
                lastLoginAt: firebase.firestore.FieldValue.serverTimestamp()
            };
            if (isMaster && currentData.role !== 'teacher') updates.role = 'teacher';
            // Garante que o avatar seja mantido caso seja válido no jogo, ou redefinido para o default
            if (!currentData.photoURL || !currentData.photoURL.startsWith('assets/avatars/')) {
                updates.photoURL = defaultAvatar;
            }
            await fbDB.collection('users').doc(cred.user.uid).set(updates, { merge: true });
            this.userData = { ...currentData, ...updates };
        }
        this._listenSessionValidity(cred.user.uid);
        return cred.user;
    }

    // ─── CREATE NEW GUILD (TEACHER) ───
    async createGuild(guildName) {
        if (!this.currentUser) throw new Error('Usuário não autenticado.');
        
        // Garante que se for master admin, a permissão e o documento estejam sincronizados
        const isMaster = this.isAdminEmail(this.currentUser.email);
        if (!this.isTeacher() && !isMaster) {
            throw new Error('Apenas Mestres podem forjar Guildas.');
        }
        
        // Se o documento ainda não está com role teacher, garante antes de criar
        try {
            const userDoc = await fbDB.collection('users').doc(this.currentUser.uid).get();
            if (!userDoc.exists || userDoc.data().role !== 'teacher') {
                await fbDB.collection('users').doc(this.currentUser.uid).set({
                    displayName: this.getDisplayName() || 'Mestre',
                    email: this.currentUser.email,
                    role: 'teacher',
                    photoURL: this.getPhotoURL() || '',
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
                this.userData = { ...(this.userData || {}), role: 'teacher' };
            }
        } catch(e) {
            console.warn('[Auth] Guild pre-check notice:', e);
        }

        const randomPart = Math.random().toString(36).substring(2, 7).toUpperCase();
        const guildCode = 'GUILDA-' + randomPart;
        const currentWorldId = (this.userData && this.userData.worldId) || 
                               (typeof app !== 'undefined' && app.engine && app.engine.state && app.engine.state.worldId) || 
                               'c_lang';

        const guildData = {
            classCode: guildCode,
            guildCode: guildCode,
            name: guildName || ('Guilda ' + randomPart),
            teacherUid: this.currentUser.uid,
            teacherName: this.getDisplayName() || 'Mestre',
            teacherEmail: this.currentUser.email,
            worldId: currentWorldId,
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
            students: [],
            chapterUnlocks: [1]
        };

        await fbDB.collection('classes').doc(guildCode).set(guildData);
        
        // Se o professor ainda não tem uma guilda ativa, seta esta
        if (!this.userData?.classCode) {
            await fbDB.collection('users').doc(this.currentUser.uid).update({ 
                classCode: guildCode,
                guildCode: guildCode 
            });
            this.userData = { ...this.userData, classCode: guildCode, guildCode: guildCode };
        }

        return guildData;
    }

    // ─── GET ALL GUILDS CREATED BY CURRENT TEACHER ───
    async getTeacherGuilds() {
        if (!this.currentUser) return [];
        try {
            const snap = await fbDB.collection('classes')
                .where('teacherUid', '==', this.currentUser.uid)
                .get();
            const currentWorldId = (this.userData && this.userData.worldId) || 
                                   (typeof app !== 'undefined' && app.engine && app.engine.state && app.engine.state.worldId) || 
                                   'c_lang';
            const guilds = [];
            snap.forEach(doc => {
                const data = doc.data();
                const gWorld = data.worldId || 'c_lang';
                // Filtra guilds pela dimensão ativa do professor
                if (gWorld === currentWorldId) {
                    guilds.push({ id: doc.id, ...data });
                }
            });
            return guilds;
        } catch (e) {
            console.warn('[Auth] getTeacherGuilds error:', e);
            return [];
        }
    }

    // ─── EDIT GUILD NAME (TEACHER) ───
    async editGuildName(guildCode, newName) {
        if (!this.currentUser) throw new Error('Usuário não autenticado.');
        if (!this.isTeacher() && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Apenas Mestres podem editar a Guilda.');
        }
        const name = (newName || '').trim();
        if (!name) throw new Error('O nome da Guilda não pode ser vazio.');
        const code = (guildCode || '').trim().toUpperCase();
        if (!code) throw new Error('Código de Guilda inválido.');

        const docRef = fbDB.collection('classes').doc(code);
        const docSnap = await docRef.get();
        if (!docSnap.exists) throw new Error('Guilda não encontrada.');
        
        const gData = docSnap.data();
        if (gData.teacherUid !== this.currentUser.uid && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Você não tem permissão para editar esta Guilda.');
        }

        await docRef.update({ name });
        return true;
    }

    // ─── DELETE GUILD (TEACHER) ───
    async deleteGuild(guildCode) {
        if (!this.currentUser) throw new Error('Usuário não autenticado.');
        if (!this.isTeacher() && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Apenas Mestres podem excluir a Guilda.');
        }
        const code = (guildCode || '').trim().toUpperCase();
        if (!code) throw new Error('Código de Guilda inválido.');

        const docRef = fbDB.collection('classes').doc(code);
        const docSnap = await docRef.get();
        if (!docSnap.exists) throw new Error('Guilda não encontrada.');

        const gData = docSnap.data();
        if (gData.teacherUid !== this.currentUser.uid && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Você não tem permissão para excluir esta Guilda.');
        }

        // Limpa classCode dos estudantes vinculados
        const sids = gData.students || [];
        for (const sid of sids) {
            try {
                const sRef = fbDB.collection('users').doc(sid);
                const sDoc = await sRef.get();
                if (sDoc.exists) {
                    const uData = sDoc.data();
                    if (uData.classCode === code || uData.guildCode === code) {
                        await sRef.update({ classCode: '', guildCode: '' });
                    }
                }
            } catch (e) {
                console.warn('[Auth] Could not unlink student on guild delete:', e);
            }
        }

        await docRef.delete();

        // Se o professor estava ativo nessa guilda, limpa da sessão local
        if (this.getClassCode() === code) {
            await fbDB.collection('users').doc(this.currentUser.uid).update({ classCode: '', guildCode: '' });
            this.userData = { ...this.userData, classCode: '', guildCode: '' };
        }

        return true;
    }

    // ─── JOIN GUILD (STUDENT) ───
    async joinGuild(guildCode) {
        if (!this.currentUser) throw new Error('Usuário não autenticado.');
        const code = (guildCode || '').trim().toUpperCase();
        if (!code) throw new Error('Digite o código da Guilda.');

        const guildDoc = await fbDB.collection('classes').doc(code).get();
        if (!guildDoc.exists) {
            throw new Error('Guilda não encontrada. Verifique o código fornecido pelo seu Mestre.');
        }

        const guildData = guildDoc.data();
        const students = guildData.students || [];
        if (!students.includes(this.currentUser.uid)) {
            students.push(this.currentUser.uid);
            await fbDB.collection('classes').doc(code).update({ students });
        }

        await fbDB.collection('users').doc(this.currentUser.uid).update({ 
            classCode: code,
            guildCode: code 
        });
        this.userData = { ...this.userData, classCode: code, guildCode: code };

        return guildData;
    }

    // ─── KICK / EXPEL STUDENT FROM GUILD (TEACHER) ───
    async kickStudent(studentUid, targetGuildCode) {
        if (!this.currentUser) throw new Error('Usuário não autenticado.');
        if (!this.isTeacher() && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Apenas Mestres podem remover aprendizes da Guilda.');
        }
        const guildCode = (targetGuildCode || this.getClassCode() || '').trim().toUpperCase();
        if (!guildCode) throw new Error('Guilda não especificada.');

        const guildRef = fbDB.collection('classes').doc(guildCode);
        const guildDoc = await guildRef.get();
        if (!guildDoc.exists) throw new Error('Guilda não encontrada.');
        
        const gData = guildDoc.data();
        if (gData.teacherUid !== this.currentUser.uid && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Você não tem permissão para gerenciar esta Guilda.');
        }

        const currentStudents = gData.students || [];
        const updatedStudents = currentStudents.filter(id => id !== studentUid);
        await guildRef.update({ students: updatedStudents });

        // Tenta desvincular o classCode do usuário expulso
        try {
            const userRef = fbDB.collection('users').doc(studentUid);
            const uDoc = await userRef.get();
            if (uDoc.exists) {
                const uData = uDoc.data();
                if (uData.classCode === guildCode || uData.guildCode === guildCode) {
                    await userRef.update({
                        classCode: '',
                        guildCode: ''
                    });
                }
            }
        } catch(e) {
            console.warn('[Auth] Could not update kicked student user doc:', e);
        }

        return true;
    }

    // ─── GET GUILD STUDENTS DATA (Mestre - SWR Enabled) ───
    async getGuildStudents(targetGuildCode, onBackgroundUpdate) {
        const code = targetGuildCode || this.getClassCode();
        if (!code) return [];
        const cleanCode = (code || '').trim().toUpperCase();
        const cacheKey = `guild_students_${cleanCode}`;

        const fetcher = async () => {
            const studentsMap = new Map();

            // 1. Query direta em lote por classCode (1 única requisição rápida para todos os alunos)
            try {
                const usersByClass = await fbDB.collection('users').where('classCode', '==', cleanCode).get();
                usersByClass.forEach(doc => {
                    const data = doc.data();
                    if (data.role !== 'teacher' && !this.isAdminEmail(data.email)) {
                        studentsMap.set(doc.id, { uid: doc.id, ...data });
                    }
                });
            } catch (err) {
                console.warn('[Auth] users where classCode query notice:', err);
            }

            // 2. Complemento caso haja alunos cadastrados apenas no array 'students' da classe
            const guildDoc = await fbDB.collection('classes').doc(cleanCode).get();
            if (guildDoc.exists) {
                const gData = guildDoc.data();
                const teacherUid = gData?.teacherUid;
                const sids = (gData.students || []).filter(sid => sid && sid !== teacherUid && !studentsMap.has(sid));

                if (sids.length > 0) {
                    for (let i = 0; i < sids.length; i += 30) {
                        const chunk = sids.slice(i, i + 30);
                        try {
                            const chunkSnap = await fbDB.collection('users')
                                .where(firebase.firestore.FieldPath.documentId(), 'in', chunk)
                                .get();
                            chunkSnap.forEach(doc => {
                                studentsMap.set(doc.id, { uid: doc.id, ...doc.data() });
                            });
                        } catch (chunkErr) {
                            const fallbackPromises = chunk.map(sid => fbDB.collection('users').doc(sid).get().then(d => d.exists ? { uid: sid, ...d.data() } : null).catch(() => null));
                            const fallbackRes = await Promise.all(fallbackPromises);
                            fallbackRes.filter(Boolean).forEach(st => studentsMap.set(st.uid, st));
                        }
                    }
                }
            }

            return Array.from(studentsMap.values());
        };

        if (typeof swrCache !== 'undefined') {
            return await swrCache.fetchWithSWR(cacheKey, fetcher, onBackgroundUpdate);
        }
        return await fetcher();
    }

    // ─── GET ALL PLATFORM USERS (Exclusivo para Professor / Mestre) ───
    async getAllPlatformUsers() {
        if (!this.currentUser) return [];
        if (!this.isTeacher() && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Acesso restrito ao Mestre da Guilda.');
        }

        try {
            const snap = await fbDB.collection('users').get();
            const currentWorldId = (this.userData && this.userData.worldId) || 
                                   (typeof app !== 'undefined' && app.engine && app.engine.state && app.engine.state.worldId) || 
                                   'c_lang';
            const users = [];
            snap.forEach(doc => {
                const data = doc.data();
                const uWorld = data.worldId || 'c_lang';
                if (uWorld === currentWorldId) {
                    users.push({
                        uid: doc.id,
                        ...data
                    });
                }
            });
            return users;
        } catch (e) {
            console.warn('[Auth] getAllPlatformUsers error:', e);
            return [];
        }
    }

    // ─── ASSIGN / MOVE STUDENT TO GUILD (Professor adiciona aluno diretamente) ───
    async assignStudentToGuild(studentUid, targetGuildCode) {
        if (!this.isTeacher() && !this.isAdminEmail(this.currentUser?.email)) {
            throw new Error('Apenas Mestres de Guilda podem remanejar alunos.');
        }
        if (!studentUid || !targetGuildCode) {
            throw new Error('UID do aluno e código da guilda são obrigatórios.');
        }

        const cleanCode = targetGuildCode.trim().toUpperCase();
        const guildRef = fbDB.collection('classes').doc(cleanCode);
        const guildDoc = await guildRef.get();

        if (!guildDoc.exists) {
            throw new Error('Guilda de destino não encontrada.');
        }

        // 1. Atualiza documento do aluno
        const userRef = fbDB.collection('users').doc(studentUid);
        const uDoc = await userRef.get();
        const oldGuildCode = uDoc.exists ? (uDoc.data()?.classCode || uDoc.data()?.guildCode) : null;

        await userRef.update({
            classCode: cleanCode,
            guildCode: cleanCode,
            guildName: guildDoc.data()?.className || guildDoc.data()?.name || cleanCode
        });

        // Invalida caches do SWR das guildas envolvidas para atualização imediata
        if (typeof swrCache !== 'undefined') {
            swrCache.remove(`guild_students_${cleanCode}`);
            swrCache.remove(`guild_members_${cleanCode}`);
            if (oldGuildCode) {
                swrCache.remove(`guild_students_${oldGuildCode.toUpperCase()}`);
                swrCache.remove(`guild_members_${oldGuildCode.toUpperCase()}`);
            }
        }

        // 2. Remove da guilda antiga se houver
        if (oldGuildCode && oldGuildCode !== cleanCode) {
            try {
                const oldGuildRef = fbDB.collection('classes').doc(oldGuildCode);
                const oldGuildDoc = await oldGuildRef.get();
                if (oldGuildDoc.exists) {
                    await oldGuildRef.update({
                        students: firebase.firestore.FieldValue.arrayRemove(studentUid)
                    });
                }
            } catch (e) {
                console.warn('[Auth] Error removing from old guild:', e);
            }
        }

        // 3. Adiciona à nova guilda
        await guildRef.update({
            students: firebase.firestore.FieldValue.arrayUnion(studentUid)
        });

        return true;
    }

    // ─── GET ALL GUILD MEMBERS WITH COMPLETE PROFILES (SWR Enabled) ───
    async getGuildMembers(targetGuildCode, onBackgroundUpdate) {
        let code = targetGuildCode || this.getClassCode();
        if (!code && this.getEffectiveGuildCode) {
            code = await this.getEffectiveGuildCode();
        }
        if (!code) return [];
        const cleanCode = (code || '').trim().toUpperCase();
        const cacheKey = `guild_members_${cleanCode}`;

        const fetcher = async () => {
            const membersMap = new Map();

            // 1. Query otimizada em lote por classCode (busca direta no banco)
            try {
                const usersByClass = await fbDB.collection('users').where('classCode', '==', cleanCode).get();
                usersByClass.forEach(doc => {
                    const data = doc.data();
                    membersMap.set(doc.id, {
                        uid: doc.id,
                        isTeacher: data.role === 'teacher' || this.isAdminEmail(data.email),
                        ...data
                    });
                });
            } catch (err) {
                console.warn('[Auth] getGuildMembers classCode query skipped/failed:', err);
            }

            // 2. Busca doc da guilda para garantir Mestre e membros registrados no array
            const guildDoc = await fbDB.collection('classes').doc(cleanCode).get();
            if (guildDoc.exists) {
                const gData = guildDoc.data();

                // Mestre da Guilda
                if (gData.teacherUid && !membersMap.has(gData.teacherUid)) {
                    try {
                        const tDoc = await fbDB.collection('users').doc(gData.teacherUid).get();
                        if (tDoc.exists) {
                            membersMap.set(gData.teacherUid, { uid: gData.teacherUid, isTeacher: true, ...tDoc.data() });
                        }
                    } catch (err) {
                        console.warn('[Auth] Error fetching teacher profile:', err);
                    }
                }

                // Membros do array que ainda não foram capturados pelo classCode
                const sids = (gData.students || []).filter(sid => sid && !membersMap.has(sid));
                if (sids.length > 0) {
                    for (let i = 0; i < sids.length; i += 30) {
                        const chunk = sids.slice(i, i + 30);
                        try {
                            const chunkSnap = await fbDB.collection('users')
                                .where(firebase.firestore.FieldPath.documentId(), 'in', chunk)
                                .get();
                            chunkSnap.forEach(doc => {
                                const data = doc.data();
                                membersMap.set(doc.id, {
                                    uid: doc.id,
                                    isTeacher: data.role === 'teacher' || this.isAdminEmail(data.email),
                                    ...data
                                });
                            });
                        } catch (chunkErr) {
                            const fallbackPromises = chunk.map(sid => fbDB.collection('users').doc(sid).get().then(d => d.exists ? { uid: sid, isTeacher: false, ...d.data() } : null).catch(() => null));
                            const fallbackRes = await Promise.all(fallbackPromises);
                            fallbackRes.filter(Boolean).forEach(st => membersMap.set(st.uid, st));
                        }
                    }
                }
            }

            // Se o usuário atual está vinculado à guilda e por algum motivo não apareceu no snapshot remoto, inclui local
            if (this.currentUser && (this.getClassCode() === cleanCode || (this.userData && (this.userData.classCode === cleanCode || this.userData.guildCode === cleanCode)))) {
                if (!membersMap.has(this.currentUser.uid)) {
                    membersMap.set(this.currentUser.uid, {
                        uid: this.currentUser.uid,
                        isTeacher: this.isTeacher(),
                        displayName: this.getDisplayName(),
                        photoURL: this.getPhotoURL(),
                        gameProgress: (typeof gameEngine !== 'undefined' && gameEngine?.state) ? gameEngine.state : (this.userData?.gameProgress || {}),
                        ...(this.userData || {})
                    });
                }
            }

            return Array.from(membersMap.values());
        };

        if (typeof swrCache !== 'undefined') {
            return await swrCache.fetchWithSWR(cacheKey, fetcher, onBackgroundUpdate);
        }
        return await fetcher();
    }

    // ─── GET CURRENT GUILD INFO ───
    async getCurrentGuildInfo() {
        let code = this.getClassCode();
        if (!code && this.getEffectiveGuildCode) {
            code = await this.getEffectiveGuildCode();
        }
        if (!code) return null;
        try {
            const doc = await fbDB.collection('classes').doc(code).get();
            if (doc.exists) return { id: doc.id, ...doc.data() };
        } catch (e) {
            console.warn('[Auth] getCurrentGuildInfo error:', e);
        }
        return null;
    }

    // ─── GET USER PROFILE BY UID ───
    async getUserProfile(uid) {
        if (!uid) return null;
        try {
            const doc = await fbDB.collection('users').doc(uid).get();
            if (doc.exists) {
                return { uid: doc.id, ...doc.data() };
            }
        } catch (e) {
            console.warn('[Auth] getUserProfile error:', e);
        }
        return null;
    }

    // ─── LOGOUT ───
    async logout() {
        this._stopSessionListener();
        sessionStorage.removeItem('gc_active_session_id');
        this.currentSessionId = null;
        await fbAuth.signOut();
        this.currentUser = null;
        this.userData = null;
    }

    // ─── DELETE ACCOUNT ───
    async deleteAccount() {
        if (!this.currentUser) throw new Error('Nenhum usuário autenticado.');
        const user = this.currentUser;
        const uid = user.uid;
        const guildCode = this.getClassCode();

        this._stopSessionListener();
        sessionStorage.removeItem('gc_active_session_id');
        this.currentSessionId = null;

        // 1. Remove o usuário da sua guilda se estiver vinculado
        if (guildCode && typeof fbDB !== 'undefined') {
            try {
                await fbDB.collection('classes').doc(guildCode).update({
                    students: firebase.firestore.FieldValue.arrayRemove(uid)
                }).catch(() => {});
            } catch(e) {
                console.warn('[Auth] Error removing from guild during account deletion:', e);
            }
        }

        // 2. Remove o documento de perfil no Firestore
        if (typeof fbDB !== 'undefined') {
            try {
                await fbDB.collection('users').doc(uid).delete().catch(() => {});
            } catch(e) {
                console.warn('[Auth] Error deleting user document:', e);
            }
        }

        // 3. Deleta a conta de autenticação do Firebase Auth
        try {
            await user.delete();
        } catch (e) {
            console.error('[Auth] user.delete error:', e);
            // Se for requires-recent-login, lança para que o modal avise o usuário
            if (e.code === 'auth/requires-recent-login') {
                throw e;
            }
            // Em outros casos (ex: rede), tenta deslogar e relança
            await fbAuth.signOut().catch(() => {});
            throw e;
        }

        this.currentUser = null;
        this.userData = null;
        return true;
    }

    // ─── GUARDA DE NÃO-REGRESSÃO PARA PROTEÇÃO CONTRA RESET DE CONTA ───
    _mergeNonRegressiveProgress(prev, next) {
        if (!prev || typeof prev !== 'object') return next;
        if (!next || typeof next !== 'object') return prev;

        const merged = { ...next };

        const prevLevel = Number(prev.level || 1);
        const nextLevel = Number(next.level || 1);
        merged.level = Math.max(prevLevel, nextLevel);

        const prevXp = Number(prev.xp || 0);
        const nextXp = Number(next.xp || 0);
        if (merged.level === prevLevel && nextXp < prevXp) {
            merged.xp = prevXp;
        }

        if (prev.introCompleted) merged.introCompleted = true;
        if (prev.onboardingCompleted) merged.onboardingCompleted = true;
        if (prev.initialized) merged.initialized = true;

        // Preserva todos os capítulos já concluídos ou em andamento
        const prevChapters = (prev.chapters && typeof prev.chapters === 'object') ? prev.chapters : {};
        const nextChapters = (next.chapters && typeof next.chapters === 'object') ? next.chapters : {};
        const mergedChapters = { ...prevChapters, ...nextChapters };
        Object.keys(prevChapters).forEach(chId => {
            const pCh = prevChapters[chId];
            const nCh = mergedChapters[chId];
            if (pCh && typeof pCh === 'object') {
                const combined = { ...pCh, ...(nCh && typeof nCh === 'object' ? nCh : {}) };
                if (pCh.completed) combined.completed = true;
                Object.keys(pCh).forEach(stepKey => {
                    if (pCh[stepKey] === true) combined[stepKey] = true;
                });
                mergedChapters[chId] = combined;
            }
        });
        merged.chapters = mergedChapters;

        // Preserva desbloqueios de capítulos (união sem regressão)
        const prevUnlocks = Array.isArray(prev.chapterUnlocks) ? prev.chapterUnlocks : [];
        const nextUnlocks = Array.isArray(next.chapterUnlocks) ? next.chapterUnlocks : [];
        if (prevUnlocks.length > 0 || nextUnlocks.length > 0) {
            merged.chapterUnlocks = Array.from(new Set([...prevUnlocks, ...nextUnlocks]));
        }

        // Preserva bosses derrotados
        if (prev.bossesDefeated && typeof prev.bossesDefeated === 'object') {
            merged.bossesDefeated = {
                ...prev.bossesDefeated,
                ...(next.bossesDefeated && typeof next.bossesDefeated === 'object' ? next.bossesDefeated : {})
            };
        }

        // Preserva câmaras do Abismo concluídas
        if (prev.abyss && typeof prev.abyss === 'object') {
            const nextAbyss = (next.abyss && typeof next.abyss === 'object') ? next.abyss : {};
            const sameSeason = !prev.abyss.seasonCycle || !nextAbyss.seasonCycle || prev.abyss.seasonCycle === nextAbyss.seasonCycle;
            if (sameSeason) {
                merged.abyss = {
                    ...prev.abyss,
                    ...nextAbyss,
                    completedChambers: {
                        ...(prev.abyss.completedChambers || {}),
                        ...(nextAbyss.completedChambers || {})
                    },
                    claimedRewards: {
                        ...(prev.abyss.claimedRewards || {}),
                        ...(nextAbyss.claimedRewards || {})
                    }
                };
            }
        }

        return merged;
    }

    // ─── FIRESTORE: SAVE/LOAD PROGRESS ───
    async saveProgress(gameState, targetUid = null, options = {}) {
        const uid = targetUid || this.currentUser?.uid;
        if (!uid || !gameState || typeof gameState !== 'object') return false;

        const isSelf = !targetUid || (this.currentUser && this.currentUser.uid === targetUid);
        const allowOverride = !!(options && options.allowOverride);
        let stateToPersist = gameState;

        if (isSelf && !allowOverride && this._lastServerProgress[uid]) {
            const prev = this._lastServerProgress[uid];
            const prevHasProgress = (
                Number(prev.level || 1) > 1 ||
                Number(prev.xp || 0) > 0 ||
                (prev.chapters && Object.keys(prev.chapters).length > 0) ||
                !!prev.introCompleted
            );
            const nextLooksBlank = (
                Number(gameState.level || 1) <= 1 &&
                Number(gameState.xp || 0) === 0 &&
                (!gameState.chapters || Object.keys(gameState.chapters).length === 0) &&
                !gameState.introCompleted
            );
            if (prevHasProgress && nextLooksBlank) {
                console.error('[Auth] BLOCKED regressive saveProgress attempt: refusing to overwrite existing progress with blank state.');
                return false;
            }
            stateToPersist = this._mergeNonRegressiveProgress(prev, gameState);
        }

        try {
            if (isSelf && this.userData) {
                this.userData.gameProgress = stateToPersist;
            }
            await fbDB.collection('users').doc(uid).set({
                gameProgress: stateToPersist,
                lastPlayed: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            try {
                this._lastServerProgress[uid] = JSON.parse(JSON.stringify(stateToPersist));
            } catch (_) {
                this._lastServerProgress[uid] = { ...stateToPersist };
            }
            return true;
        } catch (e) { 
            console.warn('[Auth] saveProgress failed:', e); 
            return false;
        }
    }

    async loadProgress() {
        if (!this.currentUser) return null;
        const uid = this.currentUser.uid;
        this._lastLoadSucceeded = false;
        this._lastLoadUid = uid;

        // Busca direta no Firestore (servidor) sem cache local
        try {
            const docPromise = fbDB.collection('users').doc(uid).get();
            const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000));
            const doc = await Promise.race([docPromise, timeoutPromise]);
            this._lastLoadSucceeded = true;
            if (doc && doc.exists) {
                const data = doc.data();
                if (data) {
                    if (this.userData) {
                        this.userData = { ...this.userData, ...data };
                    } else {
                        this.userData = data;
                    }
                    
                    let progress = data.gameProgress || {};
                    
                    // Suporte a edições manuais feitas no root do documento pelo Firebase Console
                    if (data.level !== undefined && progress.level === undefined) progress.level = data.level;
                    if (data.xp !== undefined && progress.xp === undefined) progress.xp = data.xp;
                    if (data.tokens !== undefined && progress.tokens === undefined) progress.tokens = data.tokens;
                    if (data.currentChapter !== undefined && progress.currentChapter === undefined) progress.currentChapter = data.currentChapter;
                    if (data.introCompleted !== undefined && progress.introCompleted === undefined) progress.introCompleted = data.introCompleted;
                    if (data.onboardingCompleted !== undefined && progress.onboardingCompleted === undefined) progress.onboardingCompleted = data.onboardingCompleted;

                    // Consolida bossesDefeated de múltiplas fontes possíveis no Firestore (root data.bossesDefeated, data.defeatedBosses e gameProgress)
                    const mergedBosses = {
                        ...(progress.bossesDefeated || {}),
                        ...(progress.defeatedBosses || {}),
                        ...(data.bossesDefeated || {}),
                        ...(data.defeatedBosses || {})
                    };
                    if (Object.keys(mergedBosses).length > 0) {
                        progress.bossesDefeated = mergedBosses;
                    }

                    // Tenta restaurar histórico de raid_history assincronamente em background se existirem raids
                    try {
                        fbDB.collection('raid_history').where('userId', '==', uid).get().then(raidSnap => {
                            if (raidSnap && !raidSnap.empty) {
                                let hasNew = false;
                                const curBosses = { ...(progress.bossesDefeated || {}) };
                                raidSnap.forEach(rDoc => {
                                    const rData = rDoc.data();
                                    if (rData && (rData.bossId || rData.chapterId !== undefined)) {
                                        const bKey = rData.bossId || `boss_ch${rData.chapterId}`;
                                        if (!curBosses[bKey]) {
                                            curBosses[bKey] = {
                                                completedAt: rData.timestamp?.toMillis ? rData.timestamp.toMillis() : Date.now(),
                                                chapterId: rData.chapterId !== undefined ? rData.chapterId : 0,
                                                tokensClaimed: true,
                                                timesDefeated: 1
                                            };
                                            hasNew = true;
                                        }
                                    }
                                });
                                if (hasNew && window.app && window.app.engine && window.app.engine.state) {
                                    window.app.engine.state.bossesDefeated = { ...window.app.engine.state.bossesDefeated, ...curBosses };
                                    window.app.engine.saveToCloud(true);
                                }
                            }
                        }).catch(() => {});
                    } catch (_) {}

                    // ─── RECUPERAÇÃO AUTOMÁTICA DE PROGRESSO (YVE CAMILLE / KIWIPRETO) ───
                    if (userEmail === 'yvecamilledasilvacorreia@gmail.com') {
                        const currentLvl = typeof progress.level === 'number' ? progress.level : 1;
                        const currentTokens = typeof progress.tokens === 'number' ? progress.tokens : 0;
                        const isCap5Done = progress.chapters && progress.chapters['5'] && progress.chapters['5'].completed;
                        if (currentLvl < 7 || currentTokens < 450 || !isCap5Done) {
                            console.log('[Auth] Aplicando restauração de suporte autorizada para Yve Camille (KiwiPreto)...');
                            const restoredChapters = { ...(progress.chapters || {}) };
                            [0, 1, 2, 3, 4, 5].forEach(cId => {
                                restoredChapters[cId] = {
                                    completed: true,
                                    act1: true,
                                    act2: true,
                                    act3: true,
                                    ...(restoredChapters[cId] || {})
                                };
                            });

                            const existingUnlocks = Array.isArray(progress.chapterUnlocks) ? progress.chapterUnlocks : [0];
                            const mergedUnlocks = Array.from(new Set([...existingUnlocks, 0, 1, 2, 3, 4, 5, 6])).sort((a, b) => a - b);

                            progress = {
                                ...progress,
                                level: Math.max(currentLvl, 7),
                                xp: currentLvl < 7 ? 380 : (progress.xp || 380),
                                tokens: Math.max(currentTokens, 450),
                                currentChapter: Math.max(progress.currentChapter || 0, 6),
                                chapterUnlocks: mergedUnlocks,
                                introCompleted: true,
                                onboardingCompleted: true,
                                initialized: true,
                                statPoints: Math.max(progress.statPoints || 0, 18),
                                chapters: restoredChapters
                            };

                            try {
                                fbDB.collection('users').doc(uid).set({
                                    gameProgress: progress,
                                    level: progress.level,
                                    tokens: progress.tokens,
                                    currentChapter: progress.currentChapter,
                                    lastRecoveryApplied: firebase.firestore.FieldValue.serverTimestamp()
                                }, { merge: true }).catch(err => console.warn('[Auth] Erro ao persistir auto-recovery de Yve Camille:', err));
                            } catch (errRec) {
                                console.warn('[Auth] Erro no bloco de gravação de auto-recovery de Yve:', errRec);
                            }
                        }
                    }

                    // ─── RECUPERAÇÃO AUTOMÁTICA DE PROGRESSO (WILTON) ───
                    const userEmail = (this.currentUser.email || '').toLowerCase().trim();
                    if (userEmail === 'wilton.00000030316@unicap.br') {
                        const currentLvl = typeof progress.level === 'number' ? progress.level : 1;
                        const currentTokens = typeof progress.tokens === 'number' ? progress.tokens : 0;
                        const isCap2Done = progress.chapters && progress.chapters['2'] && progress.chapters['2'].completed;
                        if (currentLvl < 4 || currentTokens < 300 || !isCap2Done) {
                            console.log('[Auth] Aplicando recuperação de suporte autorizada para Wilton...');
                            const restoredChapters = { ...(progress.chapters || {}) };
                            [0, 1, 2].forEach(cId => {
                                restoredChapters[cId] = {
                                    completed: true,
                                    act1: true,
                                    act2: true,
                                    act3: true,
                                    ...(restoredChapters[cId] || {})
                                };
                            });

                            const existingUnlocks = Array.isArray(progress.chapterUnlocks) ? progress.chapterUnlocks : [0];
                            const mergedUnlocks = Array.from(new Set([...existingUnlocks, 0, 1, 2, 3])).sort((a, b) => a - b);

                            progress = {
                                ...progress,
                                level: Math.max(currentLvl, 4),
                                xp: currentLvl < 4 ? 0 : (progress.xp || 0),
                                tokens: Math.max(currentTokens, 300),
                                currentChapter: Math.max(progress.currentChapter || 0, 3),
                                chapterUnlocks: mergedUnlocks,
                                introCompleted: true,
                                onboardingCompleted: true,
                                initialized: true,
                                statPoints: Math.max(progress.statPoints || 0, 15),
                                chapters: restoredChapters
                            };

                            // Grava no Firestore imediatamente com merge seguro
                            try {
                                fbDB.collection('users').doc(uid).set({
                                    gameProgress: progress,
                                    level: progress.level,
                                    tokens: progress.tokens,
                                    currentChapter: progress.currentChapter,
                                    lastRecoveryApplied: firebase.firestore.FieldValue.serverTimestamp()
                                }, { merge: true }).catch(err => console.warn('[Auth] Erro ao persistir auto-recovery de Wilton:', err));

                                // Cria snapshot de segurança
                                fbDB.collection('users').doc(uid).collection('progress_snapshots').doc('snapshot_suporte_recuperacao_lv4').set({
                                    trigger: 'suporte_recuperacao_lv4',
                                    level: progress.level,
                                    xp: progress.xp,
                                    tokens: progress.tokens,
                                    currentChapter: progress.currentChapter,
                                    completedChaptersCount: 3,
                                    createdTimestamp: Date.now(),
                                    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                                    gameProgress: progress
                                }, { merge: true }).catch(() => {});
                            } catch (errRec) {
                                console.warn('[Auth] Erro no bloco de gravação de auto-recovery:', errRec);
                            }
                        }
                    }

                    // ─── ATUALIZAÇÃO AUTOMÁTICA DE SUBCLASSE / CLASSE (ANALISTAS) ───
                    const lowerEmail = (this.currentUser.email || '').toLowerCase().trim();
                    const lowerDisplay = (this.currentUser.displayName || data.displayName || '').toLowerCase().trim();
                    if (lowerEmail === 'madudumaria2007@gmail.com' || lowerDisplay === 'liviappires' || lowerEmail.includes('liviappires')) {
                        if (progress.subclass !== 'analyst') {
                            console.log('[Auth] Atualizando subclasse para Analyst para o usuário:', lowerEmail || lowerDisplay);
                            progress.subclass = 'analyst';
                            try {
                                fbDB.collection('users').doc(uid).set({
                                    gameProgress: progress,
                                    subclass: 'analyst',
                                    lastSubclassUpdate: firebase.firestore.FieldValue.serverTimestamp()
                                }, { merge: true }).catch(() => {});
                            } catch (eSub) {
                                console.warn('[Auth] Erro ao sincronizar subclasse:', eSub);
                            }
                        }
                    }

                    try {
                        this._lastServerProgress[uid] = JSON.parse(JSON.stringify(progress));
                    } catch (_) {
                        this._lastServerProgress[uid] = { ...progress };
                    }

                    return progress;
                }
            }
            return null;
        } catch (e) { 
            this._lastLoadSucceeded = false;
            console.warn('[Auth] loadProgress Firestore fetch error/timeout:', e); 
            throw e;
        }
    }

    async updateDisplayName(newName) {
        if (!this.currentUser) return;
        try {
            if (this.userData) {
                this.userData.displayName = newName;
            }
            await this.currentUser.updateProfile({ displayName: newName }).catch(() => {});
            if (typeof fbDB !== 'undefined') {
                await fbDB.collection('users').doc(this.currentUser.uid).update({
                    displayName: newName
                });
            }
            return true;
        } catch (e) {
            console.error('[Auth] updateDisplayName error:', e);
            throw e;
        }
    }

    async updateProfilePhoto(photoPath) {
        if (!this.currentUser) return;
        try {
            if (this.userData) {
                this.userData.photoURL = photoPath;
            }
            if (typeof fbDB !== 'undefined') {
                await fbDB.collection('users').doc(this.currentUser.uid).update({
                    photoURL: photoPath
                });
            }
            return true;
        } catch (e) {
            console.error('[Auth] updateProfilePhoto error:', e);
            throw e;
        }
    }

    // ─── PROGRESS SNAPSHOTS (HISTÓRICO & BACKUP CONTÍNUO CONTRA PERDAS) ───
    async createProgressSnapshot(trigger = 'manual', gameState = null, slotIndex = null) {
        if (!this.currentUser) return null;
        const uid = this.currentUser.uid;
        const stateToSave = gameState || (typeof engine !== 'undefined' ? engine.state : null);
        if (!stateToSave || typeof stateToSave !== 'object') return null;

        // Validação mínima de sanidade: não grava snapshot se o estado estiver zerado/vazio
        const hasLegitData = stateToSave.level > 1 || 
                             stateToSave.xp > 0 || 
                             (stateToSave.chapters && Object.keys(stateToSave.chapters).length > 0) ||
                             stateToSave.introCompleted;
        if (!hasLegitData && trigger !== 'initial') return null;

        try {
            const snapshotsCol = fbDB.collection('users').doc(uid).collection('progress_snapshots');
            const now = Date.now();
            let snapshotId = `snap_${now}`;

            if (slotIndex === 1 || slotIndex === 2 || trigger === 'slot_1' || trigger === 'slot_2') {
                const sIdx = slotIndex || (trigger === 'slot_1' ? 1 : 2);
                snapshotId = `manual_slot_${sIdx}`;
            }

            const snapshotData = {
                id: snapshotId,
                trigger: String(trigger),
                slotIndex: (slotIndex === 1 || slotIndex === 2) ? slotIndex : (trigger.startsWith('manual_slot_') ? parseInt(trigger.replace('manual_slot_', '')) : null),
                level: Number(stateToSave.level || 1),
                xp: Number(stateToSave.xp || 0),
                currentChapter: Number(stateToSave.currentChapter || 0),
                completedChaptersCount: stateToSave.chapters ? Object.keys(stateToSave.chapters).filter(k => stateToSave.chapters[k]?.completed).length : 0,
                gameProgress: JSON.parse(JSON.stringify(stateToSave)),
                createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                createdTimestamp: now
            };

            await snapshotsCol.doc(snapshotId).set(snapshotData);

            // Limpeza circular assíncrona dos backups automáticos mais antigos (sem afetar os slots manuais fixos)
            this._pruneOldSnapshots(uid, 8).catch(() => {});

            return snapshotId;
        } catch (e) {
            console.warn('[Auth] createProgressSnapshot notice:', e);
            throw e;
        }
    }

    async _pruneOldSnapshots(uid, maxKeep = 8) {
        try {
            const snapshotsCol = fbDB.collection('users').doc(uid).collection('progress_snapshots');
            const snap = await snapshotsCol.orderBy('createdTimestamp', 'desc').get();
            // Ignora os slots manuais fixos da contagem de prune
            const autoDocs = snap.docs.filter(d => !d.id.startsWith('manual_slot_'));
            if (autoDocs.length > maxKeep) {
                const docsToDelete = autoDocs.slice(maxKeep);
                const batch = fbDB.batch();
                docsToDelete.forEach(d => batch.delete(d.ref));
                await batch.commit();
            }
        } catch (e) {
            // Silencioso para não interromper o fluxo do jogo
        }
    }

    async getProgressSnapshots(targetUid = null) {
        const uid = targetUid || this.currentUser?.uid;
        if (!uid) return [];

        try {
            const snapshotsCol = fbDB.collection('users').doc(uid).collection('progress_snapshots');
            const snap = await snapshotsCol.orderBy('createdTimestamp', 'desc').limit(10).get();
            const list = [];
            snap.forEach(doc => {
                const d = doc.data();
                list.push({
                    id: doc.id,
                    trigger: d.trigger || 'unknown',
                    level: d.level || 1,
                    xp: d.xp || 0,
                    currentChapter: d.currentChapter || 0,
                    completedChaptersCount: d.completedChaptersCount || 0,
                    createdTimestamp: d.createdTimestamp || 0,
                    createdAt: d.createdAt ? d.createdAt.toDate?.() || new Date(d.createdTimestamp) : new Date(d.createdTimestamp),
                    gameProgress: d.gameProgress || null
                });
            });
            return list;
        } catch (e) {
            console.warn('[Auth] getProgressSnapshots error:', e);
            return [];
        }
    }

    async restoreProgressSnapshot(targetUid, snapshotId) {
        const uid = targetUid || this.currentUser?.uid;
        if (!uid || !snapshotId) throw new Error('Parâmetros inválidos para restauração.');

        try {
            const snapRef = fbDB.collection('users').doc(uid).collection('progress_snapshots').doc(snapshotId);
            const snapDoc = await snapRef.get();
            if (!snapDoc.exists) throw new Error('Ponto de restauração não encontrado no servidor.');

            const data = snapDoc.data();
            if (!data || !data.gameProgress) throw new Error('Dados do snapshot estão corrompidos ou incompletos.');

            // Atualiza o documento principal do usuário (suportando restauração pelo professor para outro targetUid)
            await this.saveProgress(data.gameProgress, uid, { allowOverride: true });

            // Atualiza o estado em memória da engine se for o próprio usuário autenticado
            const activeEngine = (typeof app !== 'undefined' && app.engine) || (typeof window !== 'undefined' && window.engine) || (typeof engine !== 'undefined' ? engine : null);
            if (this.currentUser && this.currentUser.uid === uid && activeEngine) {
                activeEngine.state = { ...activeEngine.getDefaultState(), ...activeEngine._sanitizeState(data.gameProgress) };
                activeEngine._cloudLoaded = true;
                activeEngine._cloudUid = uid;
            }

            return {
                success: true,
                restoredLevel: data.level,
                restoredChaptersCount: data.completedChaptersCount,
                gameProgress: data.gameProgress
            };
        } catch (e) {
            console.error('[Auth] restoreProgressSnapshot error:', e);
            throw e;
        }
    }

    // ─── ADMIN: RESTAURAÇÃO CUSTOMIZADA DE PROGRESSO (PROTEÇÃO E REPARO) ───
    async setStudentTargetProgress(targetUid, customConfig = {}) {
        if (!this.currentUser) throw new Error('Usuário não autenticado.');
        if (!this.isTeacher() && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Apenas Mestres de Guilda podem aplicar reparos manuais de progresso.');
        }
        if (!targetUid) throw new Error('UID do aluno não informado.');

        try {
            const userRef = fbDB.collection('users').doc(targetUid);
            const userDoc = await userRef.get();
            const existingData = userDoc.exists ? userDoc.data() : {};
            let progress = existingData.gameProgress || {};

            const targetLevel = Number(customConfig.level) || 4;
            const targetTokens = Number(customConfig.tokens) || 300;
            const targetCompletedChapters = Array.isArray(customConfig.completedChapters) 
                ? customConfig.completedChapters 
                : [0, 1, 2];

            const chapters = { ...(progress.chapters || {}) };
            targetCompletedChapters.forEach(cId => {
                chapters[cId] = {
                    completed: true,
                    act1: true,
                    act2: true,
                    act3: true,
                    ...(chapters[cId] || {})
                };
            });

            const nextCh = Math.max(...targetCompletedChapters) + 1;
            const existingUnlocks = Array.isArray(progress.chapterUnlocks) ? progress.chapterUnlocks : [0];
            const mergedUnlocks = Array.from(new Set([...existingUnlocks, ...targetCompletedChapters, nextCh])).sort((a, b) => a - b);

            const updatedProgress = {
                ...progress,
                level: Math.max(progress.level || 1, targetLevel),
                xp: (progress.level || 1) < targetLevel ? 0 : (progress.xp || 0),
                tokens: Math.max(progress.tokens || 0, targetTokens),
                currentChapter: Math.max(progress.currentChapter || 0, nextCh),
                chapterUnlocks: mergedUnlocks,
                introCompleted: true,
                onboardingCompleted: true,
                initialized: true,
                statPoints: Math.max(progress.statPoints || 0, (targetLevel - 1) * 5),
                chapters
            };

            // Salva com merge seguro
            await userRef.set({
                gameProgress: updatedProgress,
                level: updatedProgress.level,
                tokens: updatedProgress.tokens,
                currentChapter: updatedProgress.currentChapter,
                lastManualRepair: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            // Cria snapshot do reparo no histórico
            await userRef.collection('progress_snapshots').doc(`snapshot_repair_lv${updatedProgress.level}_${Date.now()}`).set({
                trigger: `manual_repair_mestre_lv${updatedProgress.level}`,
                level: updatedProgress.level,
                xp: updatedProgress.xp,
                tokens: updatedProgress.tokens,
                currentChapter: updatedProgress.currentChapter,
                completedChaptersCount: Object.values(updatedProgress.chapters).filter(c => c && c.completed).length,
                createdTimestamp: Date.now(),
                createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                gameProgress: updatedProgress
            }, { merge: true });

            return {
                success: true,
                progress: updatedProgress
            };
        } catch (e) {
            console.error('[Auth] setStudentTargetProgress error:', e);
            throw e;
        }
    }

    // ─── ADMIN: ALTERAÇÃO DIRETA DE SUBCLASSE (MESTRE DA GUILDA) ───
    async setStudentSubclass(targetUid, newSubclass = 'analyst') {
        if (!this.currentUser) throw new Error('Usuário não autenticado.');
        if (!this.isTeacher() && !this.isAdminEmail(this.currentUser.email)) {
            throw new Error('Apenas Mestres de Guilda podem definir subclasses de alunos.');
        }
        if (!targetUid) throw new Error('UID do aluno não informado.');

        try {
            const userRef = fbDB.collection('users').doc(targetUid);
            const userDoc = await userRef.get();
            const existingData = userDoc.exists ? userDoc.data() : {};
            let progress = existingData.gameProgress || {};

            progress.subclass = newSubclass;

            await userRef.set({
                gameProgress: progress,
                subclass: newSubclass,
                lastSubclassUpdate: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            return {
                success: true,
                subclass: newSubclass
            };
        } catch (e) {
            console.error('[Auth] setStudentSubclass error:', e);
            throw e;
        }
    }

    // ─── HELPERS ───
    getDisplayName() {
        if (!this.currentUser) return '';
        return this.currentUser.displayName || this.currentUser.email?.split('@')[0] || '';
    }
    getPhotoURL() {
        const photo = this.userData?.photoURL;
        if (photo && photo.startsWith('assets/avatars/')) return photo;
        return this.isTeacher() ? 'assets/avatars/avatar_01.png' : 'assets/avatars/avatar_02.png';
    }
    isSignedIn() { return !!this.currentUser; }
    hasGuild() { return !!this.getClassCode(); }
}

const authManager = new AuthManager();
