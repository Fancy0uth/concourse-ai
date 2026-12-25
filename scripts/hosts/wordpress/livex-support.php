<?php
/**
 * Plugin Name: Concourse AI Support for WordPress
 * Description: 使用站点管理员配置的工作台渠道添加客服挂件和可选搜索栏。
 * Version: 1.0.0
 * Requires at least: 6.2
 * Requires PHP: 8.0
 * License: GPL-2.0-or-later
 */
namespace LiveXSupport;

defined('ABSPATH') || exit;

function configuration() {
    if (!defined('LIVEX_ORIGIN') || !defined('LIVEX_CHANNEL')) return null;
    $url = wp_parse_url(LIVEX_ORIGIN);
    if (!is_array($url) || empty($url['host']) || empty($url['scheme'])) return null;
    if (array_diff(array_keys($url), array('scheme', 'host', 'port'))) return null;
    if ($url['scheme'] !== 'https' && !($url['scheme'] === 'http' && in_array($url['host'], array('127.0.0.1', 'localhost'), true))) return null;
    if (!preg_match('/\A[A-Za-z0-9_-]{24}\z/', LIVEX_CHANNEL)) return null;
    return array('script' => rtrim(LIVEX_ORIGIN, '/') . '/sdk/livex-widget.js', 'channel' => LIVEX_CHANNEL);
}

function render($attributes = array()) {
    static $rendered = false;
    $config = configuration();
    if (!$config || $rendered || is_feed() || is_admin()) return '';
    $rendered = true;
    $args = shortcode_atts(array('search' => 'no'), $attributes, 'livex_support');
    $search = $args['search'] === 'yes';
    wp_enqueue_script('livex-support-widget', esc_url_raw($config['script']), array(), null, true);
    add_filter('script_loader_tag', static function ($tag, $handle) use ($config, $search) {
        if ($handle !== 'livex-support-widget') return $tag;
        $html = new \WP_HTML_Tag_Processor($tag);
        if (!$html->next_tag('SCRIPT')) return '';
        $html->set_attribute('data-channel', $config['channel']);
        if ($search) $html->set_attribute('data-search', 'lx-help');
        $html->set_attribute('defer', true);
        $html->set_attribute('referrerpolicy', 'no-referrer');
        return $html->get_updated_html();
    }, 10, 2);
    return $search ? '<div id="lx-help"></div>' : '';
}

add_shortcode('livex_support', __NAMESPACE__ . '\render');
