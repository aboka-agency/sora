// Sora landing page — minimal auth state manager
// No framework, no bundler. Plain vanilla JS.

(function () {
    'use strict';

    const el = document.getElementById('auth-section');
    if (!el) return;

    function getReturnPath() {
        var m = window.location.search.match(/[?&]return=([^&]+)/);
        return m ? decodeURIComponent(m[1]) : null;
    }

    function renderSignedIn(user) {
        el.innerHTML =
            '<div class="profile">' +
            (user.avatar ? '<img src="' + escapeAttr(user.avatar) + '" alt="" />' : '') +
            '<span>' + escapeHtml(user.name || user.email) + '</span>' +
            '</div>' +
            '<button class="btn btn-google" id="btn-workspace">Open Workspace</button>' +
            '<button class="btn btn-signout" id="btn-signout">Sign out</button>';

        document.getElementById('btn-workspace').addEventListener('click', function () {
            window.location.href = '/development/';
        });

        document.getElementById('btn-signout').addEventListener('click', function () {
            fetch('/api/auth/logout', { method: 'POST' })
                .then(function () { window.location.reload(); })
                .catch(function () { window.location.reload(); });
        });
    }

    function renderSignedOut() {
        var ret = getReturnPath();
        var target = '/api/auth/google' + (ret ? '?return=' + encodeURIComponent(ret) : '');

        el.innerHTML =
            '<button class="btn btn-google" id="btn-signin">Sign in with Google</button>';

        document.getElementById('btn-signin').addEventListener('click', function () {
            window.location.href = target;
        });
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

    // Boot: check session
    fetch('/api/auth/session', { credentials: 'same-origin' })
        .then(function (res) {
            if (!res.ok) throw new Error('not authenticated');
            return res.json();
        })
        .then(function (data) {
            if (data && data.user) {
                renderSignedIn(data.user);
            } else {
                renderSignedOut();
            }
        })
        .catch(function () {
            renderSignedOut();
        });
})();