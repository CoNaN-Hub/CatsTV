"""Desktop product identities shared by installer packaging and Windows acceptance.

BeefTV stays the default so the existing upstream release pipeline keeps its
behavior. CatsTV is its own Windows product with a separate install directory,
data directory, WebView profile, protocol, uninstall key, installation mutex
and environment prefix.
"""

PRODUCTS = {
    'beeftv': {
        'slug': 'beeftv',
        'name': 'BeefTV',
        'windows_exe': 'BeefTV.exe',
        'windows_exe_lower': 'beeftv.exe',
        'windows_cli': 'beeftv.exe',
        'scheme': 'beeftv',
        'registry_key': r'Software\Microsoft\Windows\CurrentVersion\Uninstall\BeefTV',
        'protocol_key': r'Software\Classes\beeftv',
        'protocol_description': 'URL:BeefTV skill link',
        'mutex': r'Local\BeefTV.Installation',
        'webview_profile_name': 'BeefTV.exe',
        'env_prefix': 'BEEFTV_',
        'temp_prefix': 'beeftv-installer-',
        'probe_temp_prefix': 'beeftv-probe-',
        'supported_platforms': ('windows-amd64', 'darwin-arm64', 'darwin-amd64', 'linux-amd64'),
    },
    'catstv': {
        'slug': 'catstv',
        'name': 'CatsTV',
        'windows_exe': 'CatsTV.exe',
        'windows_exe_lower': 'catstv.exe',
        'windows_cli': 'beeftv.exe',
        'scheme': 'catstv',
        'registry_key': r'Software\Microsoft\Windows\CurrentVersion\Uninstall\CatsTV',
        'protocol_key': r'Software\Classes\catstv',
        'protocol_description': 'URL:CatsTV skill link',
        'mutex': r'Local\CatsTV.Installation',
        'webview_profile_name': 'CatsTV.exe',
        'env_prefix': 'CATSTV_',
        'temp_prefix': 'catstv-installer-',
        'probe_temp_prefix': 'catstv-probe-',
        'supported_platforms': ('windows-amd64',),
    },
}

DEFAULT_PRODUCT = 'beeftv'


def product_spec(slug=DEFAULT_PRODUCT):
    try:
        return PRODUCTS[slug]
    except KeyError:
        raise ValueError(f'Unsupported desktop product: {slug}') from None


def env_prefixes():
    """Environment namespaces that must never leak into an acceptance run."""
    return ('CANVAS_',) + tuple(spec['env_prefix'] for spec in PRODUCTS.values())


def sanitized_environment(environ):
    prefixes = env_prefixes()
    return {key: value for key, value in environ.items() if not key.upper().startswith(prefixes)}


def windows_layout(spec, local_app_data, app_data, user_profile):
    """Return every Windows path and registration identity for a product."""
    local = type(local_app_data)(local_app_data)
    roaming = type(app_data)(app_data)
    profile = type(user_profile)(user_profile)
    name = spec['name']
    exe = spec['windows_exe']
    install_dir = local / 'Programs' / name
    webview_profile = roaming / spec['webview_profile_name']
    start_menu = roaming / 'Microsoft' / 'Windows' / 'Start Menu' / 'Programs' / name
    return {
        'install_dir': install_dir,
        'executable': install_dir / exe,
        'uninstaller': install_dir / 'Uninstall.exe',
        'log_dir': local / name / 'Installer',
        'data_dir': roaming / name,
        'webview_profile': webview_profile,
        'webview_dir': webview_profile / 'EBWebView',
        'cache_sentinel': webview_profile / 'cache-sentinel',
        'start_menu_dir': start_menu,
        'start_menu_shortcut': start_menu / f'{name}.lnk',
        'start_menu_uninstall_shortcut': start_menu / 'Uninstall.lnk',
        'desktop_shortcut': profile / 'Desktop' / f'{name}.lnk',
        'registry_uninstall_key': spec['registry_key'],
        'protocol_key': spec['protocol_key'],
        'protocol_description': spec['protocol_description'],
        'protocol_open_command': f'"{install_dir}\\{exe}" "%1"',
        'mutex': spec['mutex'],
    }
