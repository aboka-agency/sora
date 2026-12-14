// Sora Development view — loads VS Code server in an iframe for authenticated users.
// No framework, no bundler. Plain vanilla JS.

(function () {
    'use strict';

    var header = document.getElementById('header');
    var content = document.getElementById('content');
    var loading = document.getElementById('loading');
    var error = document.getElementById('error');
    var avatar = document.getElementById('avatar');
    var userName = document.getElementById('user-name');
    var signoutButton = document.getElementById('btn-signout');

    if (!header || !content || !loading || !error || !userName || !signoutButton) return;

    function showHeader() {
        header.style.display = '';
    }

    function hideLoading() {
        loading.style.display = 'none';
    }

    function showError() {
        hideLoading();
        error.style.display = '';
    }

    function redirectToLogin() {
        window.location.href = '/login?return=/development';
    }

    function escapeHtml(s) {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function escapeAttr(s) {
        return String(s).replace(/"/g, '&quot;');
    }

    function renderUser(user) {
        userName.textContent = user.name || user.email || 'Developer';

        if (user.avatar) {
            avatar.src = escapeAttr(user.avatar);
            avatar.style.display = '';
        }
    }

    function renderWorkspace() {
        var iframe = document.createElement('iframe');
        iframe.className = 'workspace';
        iframe.src = '/coder/';
        iframe.setAttribute('allow', 'clipboard-read; clipboard-write');
        content.appendChild(iframe);
    }

    function attachSignout() {
        signoutButton.addEventListener('click', function () {
            fetch('/api/auth/logout', { method: 'POST' })
                .then(function () { window.location.reload(); })
                .catch(function () { window.location.reload(); });
        });
    }

    // Boot: verify session, then reveal the workspace.
    fetch('/api/auth/session', { credentials: 'same-origin' })
        .then(function (res) {
            if (res.status === 401) {
                redirectToLogin();
                return null;
            }
            if (!res.ok) throw new Error('session request failed');
            return res.json();
        })
        .then(function (data) {
            if (data === null) return;

            if (data && data.user) {
                hideLoading();
                showHeader();
                renderUser(data.user);
                renderWorkspace();
                attachSignout();
            } else {
                redirectToLogin();
            }
        })
        .catch(function (err) {
            // Network or parsing error — surface it instead of silently redirecting.
            showError();
            console.error('Development view session check failed:', err);
        });
})();
