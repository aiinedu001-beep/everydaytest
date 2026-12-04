/* ============================================================
 * hw-auth.js｜霍格華茲題庫學院 × Supabase 登入與雲端紀錄
 * 本檔不修改原程式碼；只需在 index.html 的 </body> 前加入：
 *   <script src="hw-auth.js"></script>
 * ============================================================ */
(function () {
  'use strict';

  /* ===== ① 填入你的 Supabase 設定（Project Settings → API） ===== */
  var SUPABASE_URL = 'https://nkkjqucdrxupyeqwdefa.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_oEJigJdT65nIsCV4p4ZEEA_OUaSLJTcy';

  /* ===== ② 要雲端同步的 localStorage 鍵（對應原程式的 KEY_* 常數） ===== */
  var SYNC_KEYS = [
    'hw_bank_v1',     // 題庫 KEY_BANK
    'hw_wrong_v1',    // 錯題本 KEY_WRONG
    'hw_stats_v2',    // 學習統計 KEY_STATS
    'hw_stats_v1',    // 舊版統計 KEY_STATS_OLD
    'hw_exams_v1',    // 模擬考紀錄 KEY_EXAMS
    'hw_student_v1'   // 學生姓名 KEY_STU
  ];
  var TABLE = 'hw_user_data';
  var SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
  var NOT_CONFIGURED = SUPABASE_URL.indexOf('你的') !== -1 || SUPABASE_ANON_KEY.indexOf('你的') !== -1;

  var sb = null;
  var authUser = null;      // 已登入的使用者（用於畫面顯示）
  var currentUser = null;   // 雲端同步完成後才設定；未完成前不會上傳，避免覆蓋雲端資料
  var currentRole = 'student';
  var currentName = '';
  var pending = {}, pushTimer = null;
  var rawSetItem = Storage.prototype.setItem;
  var rawRemoveItem = Storage.prototype.removeItem;
  var $ = {}, mode = 'login';

  /* ===== ③ 攔截 localStorage 寫入：原程式每次存檔，自動排入雲端上傳佇列 ===== */
  Storage.prototype.setItem = function (key, value) {
    rawSetItem.call(this, key, value);
    if (this === window.localStorage && currentUser && SYNC_KEYS.indexOf(key) !== -1) {
      pending[key] = String(value);
      clearTimeout(pushTimer);
      pushTimer = setTimeout(flushPending, 1200);
    }
  };

  function flushPending() {
    clearTimeout(pushTimer);
    if (!sb || !currentUser) return Promise.resolve();
    var keys = Object.keys(pending);
    if (!keys.length) return Promise.resolve();
    var now = new Date().toISOString();
    var rows = keys.map(function (k) {
      return { user_id: currentUser.id, data_key: k, data_text: pending[k], updated_at: now };
    });
    pending = {};
    setStatus('同步中…');
    return sb.from(TABLE).upsert(rows, { onConflict: 'user_id,data_key' }).then(function (res) {
      if (res.error) {
        rows.forEach(function (r) { if (!(r.data_key in pending)) pending[r.data_key] = r.data_text; });
        setStatus('同步失敗，5 秒後自動重試', true);
        pushTimer = setTimeout(flushPending, 5000);
      } else {
        setStatus('已同步雲端 ✔');
      }
    });
  }

  // 切換分頁或關閉前，立即送出未上傳的紀錄
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushPending();
  });

  /* ===== ④ 登入後：雲端有資料→以雲端為準寫回本機；雲端沒有→把本機資料上傳 ===== */
  function syncFromCloud(user) {
    return sb.from(TABLE).select('data_key,data_text').eq('user_id', user.id).then(function (res) {
      if (res.error) throw res.error;
      var cloud = {};
      (res.data || []).forEach(function (r) { cloud[r.data_key] = r.data_text; });
      var changed = false, toUpload = [], now = new Date().toISOString();
      SYNC_KEYS.forEach(function (k) {
        if (cloud[k] !== undefined) {
          if (localStorage.getItem(k) !== cloud[k]) {
            rawSetItem.call(localStorage, k, cloud[k]);
            changed = true;
          }
        } else {
          var local = localStorage.getItem(k);
          if (local !== null) toUpload.push({ user_id: user.id, data_key: k, data_text: local, updated_at: now });
        }
      });
      if (!toUpload.length) return changed;
      return sb.from(TABLE).upsert(toUpload, { onConflict: 'user_id,data_key' }).then(function (r2) {
        if (r2.error) throw r2.error;
        return changed;
      });
    });
  }

  function loadProfile(user) {
    return sb.from('profiles').select('role,display_name').eq('id', user.id).maybeSingle().then(function (res) {
      var d = res.data || {};
      currentRole = d.role || 'student';
      currentName = d.display_name || (user.email || '').split('@')[0];
    });
  }

  function activate(user) {
    authUser = user;
    return loadProfile(user)
      .then(function () { return syncFromCloud(user); })
      .then(function (changed) {
        currentUser = user;
        renderButton();
        setStatus('已登入，紀錄自動同步 ✔');
        if (changed) location.reload(); // 讓原程式重新讀取雲端資料
      })
      .catch(function (e) {
        currentUser = null; // 同步失敗時不上傳，保護雲端資料
        renderButton();
        setStatus('雲端同步失敗：' + (e.message || e), true);
      });
  }

  function logout() {
    flushPending()
      .then(function () { return sb.auth.signOut(); })
      .then(function () {
        SYNC_KEYS.forEach(function (k) { rawRemoveItem.call(localStorage, k); }); // 清除本機，避免與下一位使用者混用
        location.reload();
      })
      .catch(function (e) { setStatus('登出失敗：' + (e.message || e), true); });
  }

  /* ===== ⑤ 畫面：導覽列按鈕 + 登入／註冊視窗（沿用原本的深色金色風格） ===== */
  function injectUI() {
    var css = document.createElement('style');
    css.textContent =
      '.hwa-mask{position:fixed;inset:0;z-index:10000;background:rgba(4,2,8,.72);display:flex;align-items:center;justify-content:center;padding:16px}' +
      '.hwa-box{width:100%;max-width:380px;background:rgba(18,13,27,.97);border:1.5px solid rgba(201,162,77,.6);border-radius:14px;padding:22px;color:#f2e7cc;box-shadow:0 12px 40px rgba(0,0,0,.7);font-family:"Noto Serif TC",serif}' +
      '.hwa-box h3{margin:0 0 6px;color:#f3dfa2;font-family:Cinzel,"Noto Serif TC",serif}' +
      '.hwa-hint{margin:0 0 12px;font-size:.9rem;color:#c2b496}' +
      '.hwa-box label{display:block;margin:10px 0 4px;color:#f3dfa2;font-weight:700;font-size:.95rem}' +
      '.hwa-box input{width:100%;padding:9px 10px;border:1.5px solid rgba(201,162,77,.48);border-radius:8px;background:rgba(10,7,16,.85);color:#f2e7cc;font:inherit;font-size:1rem}' +
      '.hwa-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}' +
      '.hwa-actions .btn{flex:1 1 auto}' +
      '.hwa-msg{min-height:1.4em;margin:10px 0 0;font-size:.9rem;color:#c8e6c9}' +
      '.hwa-msg.err{color:#ffab91}' +
      '.hwa-status{font-size:.82rem;color:#c2b496;align-self:center;max-width:220px}' +
      '.hwa-status.err{color:#ffab91}';
    document.head.appendChild(css);

    var mask = document.createElement('div');
    mask.id = 'hwaMask';
    mask.className = 'hwa-mask hidden';
    mask.innerHTML =
      '<div class="hwa-box" role="dialog" aria-modal="true" aria-labelledby="hwaTitle">' +
      '<h3 id="hwaTitle">登入魔法學院</h3>' +
      '<p class="hwa-hint">學生與老師皆可使用；練習紀錄會自動同步到雲端。</p>' +
      '<label for="hwaEmail">電子郵件</label>' +
      '<input id="hwaEmail" type="email" autocomplete="email" placeholder="name@example.com">' +
      '<div id="hwaNameWrap" class="hidden"><label for="hwaName">暱稱（選填）</label>' +
      '<input id="hwaName" placeholder="例如：王小明"></div>' +
      '<label for="hwaPwd">密碼</label>' +
      '<input id="hwaPwd" type="password" autocomplete="current-password" placeholder="至少 6 個字元">' +
      '<div class="hwa-actions"><button type="button" id="hwaSubmit" class="btn gold">登入</button></div>' +
      '<div class="hwa-actions">' +
      '<button type="button" id="hwaSwitch" class="btn ghost">沒有帳號？建立帳號</button>' +
      '<button type="button" id="hwaClose" class="btn ghost">關閉</button></div>' +
      '<p id="hwaMsg" class="hwa-msg" aria-live="polite"></p>' +
      '</div>';
    document.body.appendChild(mask);

    var nav = document.querySelector('header nav.toolbar');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'hwAuthBtn';
    btn.className = 'btn btn-ico';
    nav.appendChild(btn);
    var st = document.createElement('span');
    st.id = 'hwSyncStatus';
    st.className = 'hwa-status';
    nav.appendChild(st);

    $ = {
      mask: mask,
      btn: btn,
      status: st,
      email: document.getElementById('hwaEmail'),
      name: document.getElementById('hwaName'),
      nameWrap: document.getElementById('hwaNameWrap'),
      pwd: document.getElementById('hwaPwd'),
      submit: document.getElementById('hwaSubmit'),
      switchBtn: document.getElementById('hwaSwitch'),
      close: document.getElementById('hwaClose'),
      msg: document.getElementById('hwaMsg'),
      title: document.getElementById('hwaTitle')
    };

    btn.addEventListener('click', function () {
      if (authUser) {
        if (window.confirm('要登出嗎？\n雲端紀錄會保留，本機紀錄會被清除。')) logout();
      } else {
        openModal();
      }
    });
    $.close.addEventListener('click', closeModal);
    mask.addEventListener('click', function (e) { if (e.target === mask) closeModal(); });
    $.switchBtn.addEventListener('click', function () { setMode(mode === 'login' ? 'register' : 'login'); });
    $.submit.addEventListener('click', submitForm);
    $.pwd.addEventListener('keydown', function (e) { if (e.key === 'Enter') submitForm(); });
    setMode('login');
  }

  function renderButton() {
    if (!$.btn) return;
    if (authUser) {
      var roleLabel = currentRole === 'teacher' ? '老師' : '學生';
      $.btn.textContent = '👤 ' + (currentName || '已登入') + '（' + roleLabel + '）';
      $.btn.title = '點擊可登出';
    } else {
      $.btn.textContent = '🔐 登入／註冊';
      $.btn.title = '登入後紀錄會同步到雲端';
    }
  }

  function setStatus(text, isErr) {
    if (!$.status) return;
    $.status.textContent = text;
    $.status.className = 'hwa-status' + (isErr ? ' err' : '');
  }

  function setMsg(text, isErr) {
    $.msg.textContent = text;
    $.msg.className = 'hwa-msg' + (isErr ? ' err' : '');
  }

  function openModal() {
    $.mask.classList.remove('hidden');
    setMsg('');
    $.email.focus();
  }

  function closeModal() {
    $.mask.classList.add('hidden');
  }

  function setMode(m) {
    mode = m;
    var isReg = (m === 'register');
    $.title.textContent = isReg ? '建立魔法學籍' : '登入魔法學院';
    $.nameWrap.classList.toggle('hidden', !isReg);
    $.submit.textContent = isReg ? '建立帳號' : '登入';
    $.switchBtn.textContent = isReg ? '已有帳號？返回登入' : '沒有帳號？建立帳號';
    $.pwd.setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
    setMsg('');
  }

  function zhError(msg) {
    var m = String(msg || '');
    if (/Invalid login credentials/i.test(m)) return '電子郵件或密碼錯誤';
    if (/Email not confirmed/i.test(m)) return '請先到信箱點擊確認連結';
    if (/already registered|already been registered/i.test(m)) return '此信箱已註冊，請直接登入';
    if (/least 6|at least/i.test(m)) return '密碼至少需要 6 個字元';
    if (/rate limit|too many/i.test(m)) return '操作太頻繁，請稍後再試';
    return m;
  }

  function submitForm() {
    var email = $.email.value.trim();
    var pwd = $.pwd.value;
    if (!email || pwd.length < 6) {
      setMsg('請輸入電子郵件，密碼至少 6 個字元。', true);
      return;
    }
    $.submit.disabled = true;
    setMsg('處理中…');
    var job;
    if (mode === 'login') {
      job = sb.auth.signInWithPassword({ email: email, password: pwd }).then(function (res) {
        if (res.error) throw res.error;
        closeModal();
        return activate(res.data.user);
      });
    } else {
      var name = $.name.value.trim() || email.split('@')[0];
      job = sb.auth.signUp({ email: email, password: pwd, options: { data: { display_name: name } } }).then(function (res) {
        if (res.error) throw res.error;
        if (res.data.session) {
          closeModal();
          return activate(res.data.user);
        }
        setMsg('註冊成功！請到信箱點擊確認連結，再回來登入。');
        setMode('login');
      });
    }
    job.catch(function (e) {
      setMsg(zhError(e.message || e), true);
    }).then(function () {
      $.submit.disabled = false;
    });
  }

  /* ===== ⑥ 載入 Supabase SDK 並恢復登入狀態 ===== */
  function loadSDK() {
    return new Promise(function (resolve, reject) {
      if (window.supabase && window.supabase.createClient) return resolve();
      var s = document.createElement('script');
      s.src = SDK_URL;
      s.onload = resolve;
      s.onerror = function () { reject(new Error('無法載入 Supabase SDK')); };
      document.head.appendChild(s);
    });
  }

  function init() {
    injectUI();
    if (NOT_CONFIGURED) {
      setStatus('尚未設定 Supabase（請編輯 hw-auth.js）', true);
      return;
    }
    loadSDK().then(function () {
      sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      return sb.auth.getSession();
    }).then(function (res) {
      var s = res && res.data && res.data.session;
      if (s && s.user) return activate(s.user);
      renderButton();
    }).catch(function (e) {
      setStatus('Supabase 載入失敗：' + (e.message || e), true);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
