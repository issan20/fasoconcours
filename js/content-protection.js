(function () {
    'use strict';

    document.addEventListener('contextmenu', function (event) {
        event.preventDefault();
        return false;
    });

    document.addEventListener('copy', function (event) {
        event.preventDefault();
        return false;
    });

    document.addEventListener('cut', function (event) {
        event.preventDefault();
        return false;
    });

    document.addEventListener('selectstart', function (event) {
        const target = event.target;
        if (
            target
            && (
                (typeof target.matches === 'function' && target.matches('input, textarea'))
                || target.isContentEditable
            )
        ) {
            return true;
        }
        event.preventDefault();
        return false;
    });

    document.addEventListener('dragstart', function (event) {
        event.preventDefault();
        return false;
    });

    document.addEventListener('keydown', function (event) {
        const key = typeof event.key === 'string' ? event.key.toLowerCase() : event.key;
        const shortcut = event.ctrlKey || event.metaKey;

        if (
            event.key === 'F12'
            || (shortcut && ['c', 'x', 'a', 'u', 's', 'p'].includes(key))
            || (shortcut && event.shiftKey && ['i', 'j', 'c'].includes(key))
        ) {
            event.preventDefault();
            return false;
        }
    });
})();
