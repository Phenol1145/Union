import { defineConfig } from 'vitepress'
import { statSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const source = 'https://github.com/Phenol1145/Union/'

export default defineConfig({
    title: "OneLook",
    description: "极简、高效的现代化思维导图工具",
    lang: 'zh-CN',
    base: '/',
    head: [['link', { rel: 'icon', href: '/favicon.svg' }]],

    markdown: {
        config(md) {
            // Source files are readable from GitHub but aren't pages in the built site.
            const renderLink = md.renderer.rules.link_open!
            md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
                const link = tokens[index]
                const href = link.attrGet('href')
                if (href?.startsWith('../') && env.relativePath) {
                    const path = href.split(/[?#]/, 1)[0]
                    const target = posix.join('docs', posix.dirname(env.relativePath), decodeURIComponent(path))
                    if (!target.startsWith('docs/')) {
                        const info = target === '..' || target.startsWith('../')
                            ? undefined
                            : statSync(repoRoot + target, { throwIfNoEntry: false })
                        if (!info || !(info.isFile() || info.isDirectory())) {
                            throw new Error(`Missing repository file in ${env.relativePath}: ${href}`)
                        }
                        const kind = info.isDirectory() ? 'tree' : 'blob'
                        const encoded = target.split('/').map(encodeURIComponent).join('/')
                        link.attrSet('href', source + kind + '/release/union-2/' + encoded + href.slice(path.length))
                    }
                }
                return renderLink(tokens, index, options, env, renderer)
            }
        }
    },

    themeConfig: {
        logo: '/logo.svg',
        siteTitle: 'OneLook',

        nav: [
            { text: '首页', link: '/' },
            { text: '指南', link: '/guide/' },
            { text: '快捷键', link: '/guide/shortcuts' },
            { text: 'Union Wiki', link: 'https://github.com/Phenol1145/Union/wiki' },
            { text: '反馈 Union 问题', link: 'https://github.com/Phenol1145/Union/issues/new/choose' },
            { text: 'OneLook 上游应用', link: 'https://onelook.byebug.cn/' }
        ],

        sidebar: [
            {
                text: '使用指南',
                items: [
                    { text: '快速开始', link: '/guide/' },
                    { text: '核心功能', link: '/guide/features' },
                    { text: '高级技巧', link: '/guide/advanced' },
                    { text: '文件管理', link: '/guide/files' },
                    { text: '导图、数据表与图谱的逻辑目录', link: '/guide/unistorage-vfs' },
                    { text: '修改与重编译类型', link: '/guide/type-recompilation' },
                ]
            },
            {
                text: '参考手册',
                items: [
                    { text: '快捷键大全', link: '/guide/shortcuts' },
                    { text: '常见问题', link: '/guide/faq' },
                    { text: '更新日志', link: '/guide/changelog' },
                    { text: '类型与视图验收', link: '/guide/typed-acceptance' }
                ]
            },
            {
                text: '关于我们',
                items: [
                    { text: '关于', link: '/about/' },
                    { text: '发展规划', link: '/about/roadmap' },
                    { text: '友情链接', link: '/about/links' }
                ]
            }
        ],

        socialLinks: [
            { icon: 'github', link: 'https://github.com/QingJ01/onelook' }
        ],

        footer: {
            message: 'Released under the MIT License.',
            copyright: 'Copyright © 2026 OneLook'
        },

        docFooter: {
            prev: '上一页',
            next: '下一页'
        },

        outline: {
            label: '页面导航'
        },

        lastUpdated: {
            text: '最后更新于',
            formatOptions: {
                dateStyle: 'short',
                timeStyle: 'short'
            }
        },

        search: {
            provider: 'local',
            options: {
                translations: {
                    button: {
                        buttonText: '搜索文档',
                        buttonAriaLabel: '搜索文档'
                    },
                    modal: {
                        noResultsText: '无法找到相关结果',
                        resetButtonTitle: '清除查询条件',
                        footer: {
                            selectText: '选择',
                            navigateText: '切换'
                        }
                    }
                }
            }
        }
    }
})
