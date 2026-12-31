// From Nimbus by Brandon-Rios (MIT, see vendor/nimbus-upstream-LICENSE.txt), version 2.11.1.
// Color themes. Each sets the CSS variables from styles.css; "dark" and "light" are the built-in
// palettes there (no overrides). Order of the vars: bg side panel card hover active line lineStrong
// text muted faint bubble user userText btn btnHover primary primaryText, then accent.
const V = ['bg', 'side', 'panel', 'card', 'hover', 'active', 'line', 'line-strong', 'text', 'muted', 'faint',
    'bubble', 'user', 'user-text', 'btn', 'btn-hover', 'primary', 'primary-text'];
const t = (name, scheme, accent, colors, skin, look) => ({ name, scheme, accent, skin, look, vars: colors ? Object.fromEntries(colors.split(' ').map((c, i) => [V[i], c])) : null });
export const THEMES = {
    dark: t('Nimbus Dark', 'dark', '#3b82f6'),
    light: t('Nimbus Light', 'light', '#2459d6'),
    midnight: t('Midnight', 'dark', '#7c9cff', '#0b1020 #10162b #141b34 #18203d #1c2547 #232d55 #222b4d #2f3a66 #e6e9f5 #8b93b8 #5b6390 #1a2242 #c9d4ff #0b1020 #1f2850 #283264 #c9d4ff #0b1020'),
    nord: t('Nord', 'dark', '#88c0d0', '#2e3440 #3b4252 #3b4252 #434c5e #434c5e #4c566a #434c5e #4c566a #eceff4 #a3abb9 #6b7385 #3b4252 #88c0d0 #2e3440 #434c5e #4c566a #88c0d0 #2e3440'),
    dracula: t('Dracula', 'dark', '#bd93f9', '#22212c #282a36 #2c2e3c #313342 #363848 #3f4256 #383a4c #4b4e66 #f8f8f2 #a4a7c1 #6f7394 #343746 #bd93f9 #22212c #383a4c #44475a #ff79c6 #22212c'),
    solarizedDark: t('Solarized Dark', 'dark', '#268bd2', '#002b36 #073642 #073642 #0a3d4a #0d4553 #11505f #0d4553 #1a5c6b #eee8d5 #93a1a1 #657b83 #0a3d4a #b58900 #002b36 #0d4553 #11505f #2aa198 #002b36'),
    forest: t('Forest', 'dark', '#4ade80', '#0d1410 #121c16 #15211a #18261e #1c2c22 #23362a #1f2f25 #2c4234 #e3efe6 #8fa898 #5e7566 #18261e #a7e3b5 #0d1410 #1f2f25 #283c30 #a7e3b5 #0d1410'),
    rose: t('Rosé', 'dark', '#eb6f92', '#191724 #1f1d2e #232136 #26233a #2a273f #393552 #2a283e #403d58 #e0def4 #908caa #6e6a86 #26233a #ebbcba #191724 #2a273f #393552 #ebbcba #191724'),
    ocean: t('Ocean', 'dark', '#22d3ee', '#07141c #0b1c26 #0e222e #112834 #142e3b #1a3a4a #163442 #22485a #e1f3f8 #86a9b6 #577784 #112834 #9be7f5 #07141c #163442 #1d4153 #9be7f5 #07141c'),
    contrast: t('High Contrast', 'dark', '#ffd400', '#000000 #0a0a0a #111111 #111111 #1e1e1e #2a2a2a #5a5a5a #8a8a8a #ffffff #d0d0d0 #a0a0a0 #1a1a1a #ffffff #000000 #222222 #333333 #ffffff #000000'),
    oled: t('True Black (OLED)', 'dark', '#7aa2ff', '#000000 #000000 #000000 #050505 #121212 #1a1a1a #161616 #262626 #f2f2f2 #9a9a9a #5c5c5c #0b0b0b #1c1c1c #f2f2f2 #111111 #1c1c1c #f2f2f2 #000000'),
    paper: t('Paper', 'light', '#b0562a', '#fbf7ef #f3ecdf #efe7d8 #fffcf6 #ebe2d1 #e3d8c4 #e4dac8 #d3c6ae #2b2620 #776c5d #a89c88 #f1e9da #2b2620 #fbf7ef #ece3d2 #e3d8c4 #2b2620 #fbf7ef'),
    solarizedLight: t('Solarized Light', 'light', '#1d6fa8', '#fdf6e3 #f5eedb #eee8d5 #fffbef #e9e2cf #e1d9c4 #e4ddc9 #d3cbb5 #073642 #586e75 #93a1a1 #eee8d5 #073642 #fdf6e3 #eee8d5 #e1d9c4 #073642 #fdf6e3'),
    sky: t('Sky', 'light', '#2563eb', '#f7faff #eef4fd #e9f0fb #ffffff #e1eafa #d6e2f7 #dbe5f5 #c4d4ee #0f1b33 #5a6b8a #93a2bd #e8effb #1d4ed8 #ffffff #e6eefb #d6e2f7 #1d4ed8 #ffffff'),
    blossom: t('Blossom', 'light', '#db2777', '#fff8fb #fdeef4 #fbe9f1 #ffffff #f8e0eb #f3d3e2 #f4dbe6 #e9c3d5 #2e1622 #82586c #b896a6 #fbe7f0 #9d174d #ffffff #f8e3ed #f3d3e2 #9d174d #ffffff'),
    // Modern look on top of the normal design (glass.css, [data-look=glass]); not a retro skin.
    glass: t('Liquid Glass', 'dark', '#5b8cff', '#000000 transparent rgba(255,255,255,.05) rgba(255,255,255,.05) rgba(255,255,255,.10) rgba(255,255,255,.14) rgba(255,255,255,.10) rgba(255,255,255,.18) #f2f2f4 #a6a6ad #85858c rgba(255,255,255,.07) rgba(255,255,255,.16) #ffffff rgba(255,255,255,.08) rgba(255,255,255,.14) #ffffff #000000', null, 'glass'),
    // Retro skins: a palette plus extra styling in styles.css ([data-skin=…]): bevels, title bars, fonts.
    win95: t('Windows 95', 'light', '#000080', '#008080 #c0c0c0 #c0c0c0 #ffffff #d4d0c8 #000080 #808080 #404040 #000000 #303030 #707070 #ffffff #000080 #ffffff #c0c0c0 #d4d0c8 #000080 #ffffff', 'win95'),
    xp: t('Windows XP', 'light', '#316ac5', '#ece9d8 #d6dff7 #ece9d8 #ffffff #c1d2ee #316ac5 #b5b2a2 #7f9db9 #000000 #444444 #808080 #ffffff #316ac5 #ffffff #f4f3ee #e3e2da #3c9a32 #ffffff', 'xp'),
    vista: t('Windows Vista', 'dark', '#4cc2ff', '#0d1822 #13212e #162635 #1a2b3a #20364a #2a4a66 #24384a #34506a #eef6ff #9fb6cc #66809a #1c2e40 #3a8fd0 #ffffff #1f3346 #284259 #4cc2ff #04121f', 'vista'),
    win7: t('Windows 7', 'light', '#3399ff', '#eaf1fb #dae6f4 #e3ecf7 #ffffff #dcebfc #c4dcf7 #c9d8ea #a6bdd8 #1e2b3a #4b5d73 #8798ad #ffffff #2b74c7 #ffffff #f1f5fa #e2ecf7 #2b74c7 #ffffff', 'win7'),
    ubuntu: t('Ubuntu', 'dark', '#e95420', '#300a24 #2c001e #3a1030 #3f1535 #4a1b40 #5e2750 #4a1b40 #6b3460 #ffffff #c9b4c3 #8f7088 #3f1535 #e95420 #ffffff #4a1b40 #5e2750 #e95420 #ffffff', 'ubuntu'),
    gnome: t('GNOME Adwaita', 'light', '#3584e4', '#fafafa #ebebeb #f6f5f4 #ffffff #e6e6e6 #dcdcdc #e0e0e0 #cdc7c2 #2e3436 #5e5c64 #9a9996 #f0f0f0 #3584e4 #ffffff #ececec #e0e0e0 #3584e4 #ffffff', 'gnome'),
    breeze: t('KDE Breeze', 'dark', '#3daee9', '#1b1e20 #232629 #2a2e32 #31363b #3a4045 #3daee933 #3a4045 #4d5257 #fcfcfc #a1a9b1 #6e757c #31363b #3daee9 #ffffff #31363b #3a4045 #3daee9 #ffffff', 'breeze'),
    mint: t('Linux Mint', 'dark', '#8bb158', '#2b2b2b #303030 #353535 #383838 #404040 #4a5a36 #404040 #505050 #e6e6e6 #a8a8a8 #747474 #383838 #8bb158 #1b1b1b #3a3a3a #454545 #8bb158 #1b1b1b', 'mint'),
    macos9: t('Mac OS 9', 'light', '#6666cc', '#dddddd #d4d4d4 #dddddd #ffffff #e4e4f4 #ccccff #a4a4a4 #666666 #000000 #3a3a3a #777777 #ffffff #ccccff #000000 #eeeeee #e2e2e2 #6666cc #ffffff', 'macos9'),
    beos: t('BeOS', 'light', '#336698', '#336698 #d8d8d8 #e0e0e0 #ffffff #cfcfcf #ffcb00 #a8a8a8 #6e6e6e #000000 #3d3d3d #777777 #ffffff #ffcb00 #000000 #e8e8e8 #d6d6d6 #336698 #ffffff', 'beos'),
    nextstep: t('NeXTSTEP', 'light', '#000000', '#555555 #aaaaaa #aaaaaa #c4c4c4 #bcbcbc #ffffff #6b6b6b #000000 #000000 #2e2e2e #555555 #c4c4c4 #000000 #ffffff #aaaaaa #bdbdbd #000000 #ffffff', 'next'),
    amiga: t('Amiga Workbench', 'dark', '#ff8800', '#0055aa #0055aa #0055aa #0b60b5 #1a6cc0 #ff8800 #ffffff66 #ffffff #ffffff #e2ebff #b3c8ec #0b60b5 #ff8800 #000000 #0055aa #1a6cc0 #ff8800 #000000', 'amiga'),
    copland: t('Copland OS', 'dark', '#4fb4ff', '#040a2a #050c33 #07103d #0a1548 #0e1c5c #13287a #1a2f7a #2a4aa8 #d8e8ff #8fb0e6 #5470b0 #0a1650 #2f6fe0 #ffffff #0c1a55 #12256f #5fd0ff #031033', 'copland'),
    terminal: t('Terminal', 'dark', '#33ff66', '#000000 #050805 #070b07 #0a100a #0f1a0f #123312 #134013 #1d5c1d #33ff66 #22bb4a #178a35 #071207 #33ff66 #000000 #0a170a #123312 #33ff66 #000000', 'term')
};
// "system" follows the device: one theme for dark mode, one for light.
export function resolveTheme(prefs, systemDark) {
    if (prefs.theme === 'system')
        return THEMES[systemDark ? (prefs.darkTheme || 'dark') : (prefs.lightTheme || 'light')];
    return THEMES[prefs.theme] || THEMES.dark;
}
export function applyThemeVars(root, theme, accent) {
    root.dataset.theme = theme.scheme;
    if (theme.skin)
        root.dataset.skin = theme.skin;
    else
        delete root.dataset.skin;
    if (theme.look)
        root.dataset.look = theme.look;
    else
        delete root.dataset.look;
    for (const k of V)
        root.style.removeProperty('--' + k);
    if (theme.vars)
        for (const [k, v] of Object.entries(theme.vars))
            root.style.setProperty('--' + k, v);
    root.style.setProperty('--accent', accent || theme.accent);
    return (theme.look ? theme.vars?.bg : theme.vars?.side) || (theme.scheme === 'dark' ? '#0e0e0f' : '#f6f6f7');
}
