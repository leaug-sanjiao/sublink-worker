export const formLogicFn = (t) => {
    window.formData = function () {
        // Inline parseSurgeConfigInput to make it available in toString()
        const parseSurgeValue = (rawValue = '') => {
            const trimmed = rawValue.trim();
            if (trimmed === '') return '';
            const unquoted = trimmed.replace(/^"(.*)"$/, '$1');
            const lower = unquoted.toLowerCase();
            if (lower === 'true') return true;
            if (lower === 'false') return false;
            if (/^-?\d+(\.\d+)?$/.test(unquoted)) return Number(unquoted);
            return unquoted;
        };

        const convertSurgeIniToJson = (content) => {
            const lines = content.split(/\r?\n/);
            const config = {};
            let currentSection = null;
            const ensureObject = (key) => {
                if (!config[key]) config[key] = {};
                return config[key];
            };
            const ensureArray = (key) => {
                if (!config[key]) config[key] = [];
                return config[key];
            };
            for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line || line.startsWith(';') || line.startsWith('#')) continue;
                const sectionMatch = line.match(/^\[(.+)]$/);
                if (sectionMatch) {
                    currentSection = sectionMatch[1].trim();
                    continue;
                }
                if (!currentSection) continue;
                const sectionName = currentSection.toLowerCase();
                if (sectionName === 'general' || sectionName === 'replica') {
                    const equalsIndex = line.indexOf('=');
                    if (equalsIndex === -1) continue;
                    const key = line.slice(0, equalsIndex).trim();
                    const value = line.slice(equalsIndex + 1).trim();
                    if (!key) continue;
                    const target = ensureObject(sectionName);
                    target[key] = parseSurgeValue(value);
                } else if (sectionName === 'proxy') {
                    ensureArray('proxies').push(line);
                } else if (sectionName === 'proxy group') {
                    ensureArray('proxy-groups').push(line);
                } else if (sectionName === 'rule') {
                    ensureArray('rules').push(line);
                } else {
                    ensureArray(sectionName).push(line);
                }
            }
            if (!config.general && !config.replica && !config.proxies && !config['proxy-groups']) {
                throw new Error('Unable to parse Surge INI content');
            }
            return config;
        };

        const parseSurgeConfigInput = (content) => {
            const trimmed = content.trim();
            if (!trimmed) throw new Error('Config content is empty');
            try {
                return { configObject: JSON.parse(trimmed), convertedFromIni: false };
            } catch {
                const converted = convertSurgeIniToJson(content);
                return { configObject: converted, convertedFromIni: true };
            }
        };

        return {
            input: '',
            mergeMode: 'normal',
            smartInput: '',
            mainExit: '',
            aiExit: '',
            googleExit: '',
            relayMode: 'auto',
            mergeSummary: null,
            mergeError: '',
            sourceError: '',
            fixedInput: '',
            includeServerExits: false,
            landingInput: '',
            chainEnabled: true,
            combinationWarning: '',
            showAdvanced: false,
            // Accordion states for each section (二级手风琴状态)
            accordionSections: {
                rules: true,        // 规则选择 - 默认展开
                customRules: false, // 自定义规则
                general: false,     // 通用设置
                baseConfig: false,  // 基础配置
                ua: false          // User Agent
            },
            selectedRules: [],
            selectedPredefinedRule: 'balanced',
            subconverterCopied: false,
            groupByCountry: false,
            includeAutoSelect: true,
            enableClashUI: false,
            externalController: '',
            externalUiDownloadUrl: '',
            configType: 'singbox',
            configEditor: '',
            savingConfig: false,
            currentConfigId: '',
            saveConfigText: '',
            savingConfigText: '',
            configContentRequiredText: '',
            configSaveFailedText: '',
            configValidationState: '',
            configValidationMessage: '',
            customUA: '',
            loading: false,
            generatedLinks: null,
            shortenedLinks: null,
            accessToken: '',
            qrCodeDataUrl: '',
            shortening: false,
            customShortCode: '',
            parsingUrl: false,
            parseDebounceTimer: null,
            // These will be populated from window.APP_TRANSLATIONS
            processingText: '',
            convertText: '',
            shortenLinksText: '',
            shorteningText: '',
            showFullLinksText: '',

            init() {
                // Load translations
                if (window.APP_TRANSLATIONS) {
                    this.processingText = window.APP_TRANSLATIONS.processing;
                    this.convertText = window.APP_TRANSLATIONS.convert;
                    this.shortenLinksText = window.APP_TRANSLATIONS.shortenLinks;
                    this.shorteningText = window.APP_TRANSLATIONS.shortening;
                    this.showFullLinksText = window.APP_TRANSLATIONS.showFullLinks;
                    this.saveConfigText = window.APP_TRANSLATIONS.saveConfig;
                    this.savingConfigText = window.APP_TRANSLATIONS.savingConfig;
                    this.configContentRequiredText = window.APP_TRANSLATIONS.configContentRequired;
                    this.configSaveFailedText = window.APP_TRANSLATIONS.configSaveFailed;
                }

                // Load saved data
                this.input = localStorage.getItem('inputTextarea') || '';
                this.includeServerExits = !!window.APP_SERVER_EXITS_AVAILABLE && localStorage.getItem('includeServerExits') !== 'false';
                this.chainEnabled = localStorage.getItem('nodeChainsEnabled') !== 'false';
                this.showAdvanced = localStorage.getItem('advancedToggle') === 'true';
                this.groupByCountry = localStorage.getItem('groupByCountry') === 'true';
                this.includeAutoSelect = localStorage.getItem('includeAutoSelect') !== 'false';
                this.enableClashUI = localStorage.getItem('enableClashUI') === 'true';
                this.externalController = localStorage.getItem('externalController') || '';
                this.externalUiDownloadUrl = localStorage.getItem('externalUiDownloadUrl') || '';
                this.customUA = localStorage.getItem('userAgent') || '';
                this.configEditor = localStorage.getItem('configEditor') || '';
                this.configType = localStorage.getItem('configType') || 'singbox';
                this.customShortCode = localStorage.getItem('customShortCode') || '';
                const initialUrlParams = new URLSearchParams(window.location.search);
                this.currentConfigId = initialUrlParams.get('configId') || '';

                // Load accordion states
                const savedAccordion = localStorage.getItem('accordionSections');
                if (savedAccordion) {
                    try {
                        this.accordionSections = JSON.parse(savedAccordion);
                    } catch (e) {
                        // If parsing fails, keep defaults
                    }
                }

                // Initialize rules
                this.applyPredefinedRule();

                // Watchers to save state
                this.$watch('input', val => {
                    localStorage.setItem('inputTextarea', val);
                    this.handleInputChange(val);
                });
                this.$watch('mergeMode', () => {
                    clearTimeout(this.parseDebounceTimer);
                    this.resetResults();
                    if (this.mergeMode === 'normal') this.handleInputChange(this.input);
                });
                for (const field of ['smartInput', 'includeServerExits', 'mainExit', 'aiExit', 'googleExit', 'relayMode', 'selectedRules']) {
                    this.$watch(field, () => {
                        if (this.mergeMode === 'smart') this.resetResults();
                    });
                }
                this.$watch('showAdvanced', val => localStorage.setItem('advancedToggle', val));
                this.$watch('chainEnabled', val => localStorage.setItem('nodeChainsEnabled', val));
                this.$watch('includeServerExits', val => localStorage.setItem('includeServerExits', val));
                this.$watch('groupByCountry', val => localStorage.setItem('groupByCountry', val));
                this.$watch('includeAutoSelect', val => localStorage.setItem('includeAutoSelect', val));
                this.$watch('enableClashUI', val => localStorage.setItem('enableClashUI', val));
                this.$watch('externalController', val => localStorage.setItem('externalController', val));
                this.$watch('externalUiDownloadUrl', val => localStorage.setItem('externalUiDownloadUrl', val));
                this.$watch('customUA', val => localStorage.setItem('userAgent', val));
                this.$watch('configEditor', val => {
                    localStorage.setItem('configEditor', val);
                    this.resetConfigValidation();
                });
                this.$watch('configType', val => {
                    localStorage.setItem('configType', val);
                    this.resetConfigValidation();
                });
                this.$watch('customShortCode', val => localStorage.setItem('customShortCode', val));
                this.$watch('accordionSections', val => localStorage.setItem('accordionSections', JSON.stringify(val)), { deep: true });
            },

            toggleAccordion(section) {
                this.accordionSections[section] = !this.accordionSections[section];
            },

            applyPredefinedRule() {
                if (this.selectedPredefinedRule === 'custom') return;

                // PREDEFINED_RULE_SETS will be injected globally
                const rules = window.PREDEFINED_RULE_SETS;
                if (rules && rules[this.selectedPredefinedRule]) {
                    this.selectedRules = rules[this.selectedPredefinedRule];
                }
            },

            getSubconverterUrl() {
                const origin = window.location.origin;
                const params = new URLSearchParams();

                // Use preset name directly if a predefined rule set is selected
                if (this.selectedPredefinedRule && this.selectedPredefinedRule !== 'custom') {
                    params.append('selectedRules', this.selectedPredefinedRule);
                } else if (this.selectedPredefinedRule === 'custom') {
                    params.append('selectedRules', JSON.stringify(this.selectedRules));
                }

                // Include customRules when available (best-effort; may make URL long)
                try {
                    const customRulesInput = document.querySelector('input[name="customRules"]');
                    const customRules = customRulesInput && customRulesInput.value ? JSON.parse(customRulesInput.value) : [];
                    if (Array.isArray(customRules) && customRules.length > 0) {
                        params.append('customRules', JSON.stringify(customRules));
                    }
                } catch { }

                if (!this.includeAutoSelect) {
                    params.append('include_auto_select', 'false');
                }

                if (this.groupByCountry) {
                    params.append('group_by_country', 'true');
                }

                // Include lang parameter so subconverter gets correct group names
                const appLang = window.APP_LANG || 'zh-CN';
                if (appLang !== 'zh-CN') {
                    params.append('lang', appLang);
                }

                const queryString = params.toString();
                return origin + '/subconverter' + (queryString ? '?' + queryString : '');
            },

            copySubconverterUrl() {
                const url = this.getSubconverterUrl();
                navigator.clipboard.writeText(url).then(() => {
                    this.subconverterCopied = true;
                    setTimeout(() => this.subconverterCopied = false, 2000);
                }).catch(() => {});
            },

            resetConfigValidation() {
                this.configValidationState = '';
                this.configValidationMessage = '';
            },

            async saveBaseConfig() {
                const content = (this.configEditor || '').trim();
                if (!content) {
                    alert(this.configContentRequiredText || window.APP_TRANSLATIONS.configContentRequired);
                    return;
                }

                let payloadContent = this.configEditor;
                if (this.configType === 'surge') {
                    try {
                        const { configObject } = parseSurgeConfigInput(this.configEditor);
                        payloadContent = JSON.stringify(configObject);
                    } catch (parseError) {
                        const prefix = window.APP_TRANSLATIONS.configValidationError || 'Config validation error:';
                        alert(`${prefix} ${parseError?.message || ''}`.trim());
                        return;
                    }
                }

                this.savingConfig = true;
                try {
                    const response = await fetch('/config', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            type: this.configType,
                            content: payloadContent
                        })
                    });
                    const responseText = await response.text();
                    if (!response.ok) {
                        throw new Error(responseText || response.statusText || 'Request failed');
                    }
                    const configId = responseText.trim();
                    if (!configId) {
                        throw new Error('Missing config ID');
                    }
                    this.currentConfigId = configId;
                    this.updateConfigIdInUrl(configId);

                    const successMessage = window.APP_TRANSLATIONS.saveConfigSuccess || 'Configuration saved successfully!';
                    alert(`${successMessage}\nID: ${configId}`);
                } catch (error) {
                    console.error('Failed to save base config:', error);
                    const errorPrefix = this.configSaveFailedText || window.APP_TRANSLATIONS.configSaveFailed || 'Failed to save configuration';
                    alert(`${errorPrefix}: ${error?.message || 'Unknown error'}`);
                } finally {
                    this.savingConfig = false;
                }
            },

            validateBaseConfig() {
                const content = (this.configEditor || '').trim();
                if (!content) {
                    this.configValidationState = 'error';
                    this.configValidationMessage = this.configContentRequiredText || window.APP_TRANSLATIONS.configContentRequired;
                    return;
                }

                try {
                    if (this.configType === 'clash') {
                        if (!window.jsyaml || !window.jsyaml.load) {
                            throw new Error(window.APP_TRANSLATIONS.parserUnavailable || 'Parser unavailable. Please refresh and try again.');
                        }
                        window.jsyaml.load(content);
                        this.configValidationState = 'success';
                        this.configValidationMessage =
                            window.APP_TRANSLATIONS.validYamlConfig || 'YAML config is valid';
                    } else if (this.configType === 'surge') {
                        parseSurgeConfigInput(this.configEditor);
                        this.configValidationState = 'success';
                        this.configValidationMessage =
                            window.APP_TRANSLATIONS.validJsonConfig || 'JSON config is valid';
                    } else {
                        JSON.parse(content);
                        this.configValidationState = 'success';
                        this.configValidationMessage =
                            window.APP_TRANSLATIONS.validJsonConfig || 'JSON config is valid';
                    }
                } catch (error) {
                    this.configValidationState = 'error';
                    const prefix = window.APP_TRANSLATIONS.configValidationError || 'Config validation error: ';
                    this.configValidationMessage = `${prefix}${error?.message || ''}`;
                }
            },

            clearBaseConfig() {
                if (confirm(window.APP_TRANSLATIONS.confirmClearConfig)) {
                    this.configEditor = '';
                    localStorage.removeItem('configEditor');
                    this.currentConfigId = '';
                    this.updateConfigIdInUrl(null);
                }
            },

            clearAll() {
                if (confirm(window.APP_TRANSLATIONS.confirmClearAll)) {
                    this.input = '';
                    this.smartInput = '';
                    this.mainExit = this.aiExit = this.googleExit = '';
                    this.relayMode = 'auto';
                    this.fixedInput = '';
                    this.landingInput = '';
                    this.generatedLinks = null;
                    this.shortenedLinks = null;
                    this.customShortCode = '';
                    // Also clear from localStorage
                    localStorage.removeItem('customShortCode');
                }
            },

            updateConfigIdInUrl(configId) {
                const url = new URL(window.location.href);
                if (configId) {
                    url.searchParams.set('configId', configId);
                } else {
                    url.searchParams.delete('configId');
                }
                window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
            },

            async loadAccessToken() {
                if (this.accessToken) return;

                const response = await fetch('/access-token', { cache: 'no-store' });
                if (response.status === 404) return;
                if (!response.ok) throw new Error('Access token is unavailable');

                this.accessToken = (await response.text()).trim();
                if (!this.accessToken) throw new Error('Access token is empty');
            },

            withAccessToken(url) {
                if (!this.accessToken) return url;

                const protectedUrl = new URL(url);
                protectedUrl.searchParams.set('token', this.accessToken);
                return protectedUrl.toString();
            },

            showQrCode(url) {
                if (!url || typeof window.qrcode !== 'function') {
                    alert(window.APP_TRANSLATIONS.tryShortLinks);
                    return;
                }

                try {
                    const qr = window.qrcode(0, 'M');
                    qr.addData(url);
                    qr.make();
                    this.qrCodeDataUrl = qr.createDataURL(6, 8);
                } catch {
                    alert(window.APP_TRANSLATIONS.tryShortLinks);
                }
            },

            resetResults() {
                this.generatedLinks = null;
                this.shortenedLinks = null;
                this.combinationWarning = '';
                this.mergeSummary = null;
                this.mergeError = '';
            },

            async mergeClash(params) {
                const sources = this.smartInput.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
                    try {
                        const url = new URL(line);
                        if (url.origin === location.origin && /^\/c\/[\w-]+$/.test(url.pathname)) {
                            return url.origin + url.pathname;
                        }
                    } catch { /* The server validates node syntax. */ }
                    return line;
                });
                params.set('config', sources.join('\n'));
                params.set('smart_merge', 'true');
                params.set('relay_mode', this.relayMode);
                if (this.mainExit) params.set('main_exit', this.mainExit);
                if (this.aiExit) params.set('ai_exit', this.aiExit);
                if (this.googleExit) params.set('google_exit', this.googleExit);
                params.set('lang', window.APP_LANG);
                const clash = this.withAccessToken(location.origin + '/clash?' + params.toString());
                const result = await fetch(clash);
                if (!result.ok || !result.headers.has('X-Smart-Merge')) {
                    const detail = result.status === 400 ? await result.text() : '';
                    this.mergeError = detail || window.APP_TRANSLATIONS.nodeCombinationsInvalid;
                    return;
                }
                this.mergeSummary = JSON.parse(decodeURIComponent(result.headers.get('X-Smart-Merge')));
                this.generatedLinks = { clash };
                const android = this.withAccessToken(location.origin + '/android?' + params.toString());
                const phone = await fetch(android).catch(() => null);
                if (phone?.ok && phone.headers.has('X-Mobile-Mode')) {
                    this.generatedLinks.android = android;
                    this.generatedLinks.xray = this.withAccessToken(location.origin + '/xray?' + params.toString());
                    if (phone.headers.get('X-Mobile-Mode') === 'nodes') this.combinationWarning = '手机端仅提供 ' + phone.headers.get('X-Mobile-Nodes') + ' 个兼容节点，不含 Clash 分流规则。';
                } else this.combinationWarning = '当前来源不支持手机输出，请检查节点协议。';
            },

            async submitForm() {
                if (this.mergeMode === 'normal' && this.isSubscriptionUrl(this.input.trim())) {
                    if (this.parsingUrl) return;
                    clearTimeout(this.parseDebounceTimer);
                    await this.tryParseSubscriptionUrl(this.input.trim());
                    if (this.sourceError || this.isSubscriptionUrl(this.input.trim())) return;
                }
                this.loading = true;
                this.resetResults();
                const smart = this.mergeMode === 'smart';
                try {
                    if (!smart && this.landingInput.trim() && this.chainEnabled && !this.includeServerExits && !this.input.trim()) {
                        alert(window.APP_TRANSLATIONS.nodeChainsRequireFront);
                        return;
                    }
                    await this.loadAccessToken();

                    // Get custom rules from the child component via the hidden input
                    const customRulesInput = document.querySelector('input[name="customRules"]');
                    const customRules = customRulesInput && customRulesInput.value ? JSON.parse(customRulesInput.value) : [];

                    // Construct URLs
                    const origin = window.location.origin;
                    const params = new URLSearchParams();
                    if (!smart) params.append('config', this.input);
                    const explicitCombinations = !smart && !!(this.fixedInput.trim() || this.landingInput.trim());
                    const combinations = this.includeServerExits || explicitCombinations;
                    if (this.includeServerExits) params.append('server_exits', 'true');
                    if (!smart) {
                        if (this.includeServerExits && this.chainEnabled && !this.landingInput.trim()) params.append('chainFixedExits', 'true');
                        if (this.fixedInput.trim()) params.append('fixedNodes', this.fixedInput);
                        if (this.landingInput.trim()) params.append('landingNodes', this.landingInput);
                        if (this.landingInput.trim() && this.chainEnabled) params.append('chain', 'true');
                    }
                    params.append('ua', this.customUA);
                    params.append('selectedRules', JSON.stringify(this.selectedRules));
                    params.append('customRules', JSON.stringify(customRules));

                    if (!smart && !combinations && this.groupByCountry) params.append('group_by_country', 'true');
                    if (smart || combinations || !this.includeAutoSelect) params.append('include_auto_select', 'false');
                    if (this.enableClashUI) params.append('enable_clash_ui', 'true');
                    if (this.externalController) params.append('external_controller', this.externalController);
                    if (this.externalUiDownloadUrl) params.append('external_ui_download_url', this.externalUiDownloadUrl);
                    if (smart) {
                        await this.mergeClash(params);
                        if (this.generatedLinks) this.$nextTick(() => document.getElementById('subscription-results')?.scrollIntoView({ behavior: 'smooth' }));
                        return;
                    }

                    // Add configId if present in URL
                    const urlParams = new URLSearchParams(window.location.search);
                    const configId = this.currentConfigId || urlParams.get('configId');
                    if (!combinations && configId) {
                        params.append('configId', configId);
                    }

                    const queryString = params.toString();

                    this.generatedLinks = {
                        singbox: this.withAccessToken(origin + '/singbox?' + queryString),
                        clash: this.withAccessToken(origin + '/clash?' + queryString)
                    };
                    if (combinations) {
                        const clashResponse = await fetch(this.generatedLinks.clash);
                        if (!clashResponse.ok) {
                            this.generatedLinks = null;
                            alert(window.APP_TRANSLATIONS.nodeCombinationsInvalid);
                            return;
                        }
                        const nativeUrl = this.withAccessToken(origin + '/v2rayn?' + queryString);
                        try {
                            const nativeResponse = await fetch(nativeUrl);
                            if (nativeResponse.ok) {
                                this.generatedLinks.v2rayn = nativeUrl;
                                const count = Number(nativeResponse.headers.get('X-Excluded-Front-Nodes') || 0);
                                if (count) this.combinationWarning = window.APP_TRANSLATIONS.nodeChainsExcluded.replace('{count}', String(count));
                            } else {
                                this.combinationWarning = window.APP_TRANSLATIONS.nodeChainsNativeUnavailable;
                            }
                        } catch {
                            this.combinationWarning = window.APP_TRANSLATIONS.nodeChainsNativeUnavailable;
                        }
                        if (!explicitCombinations) this.generatedLinks.xray = this.withAccessToken(origin + '/xray?' + queryString);
                    } else {
                        this.generatedLinks.xray = this.withAccessToken(origin + '/xray?' + queryString);
                        this.generatedLinks.surge = this.withAccessToken(origin + '/surge?' + queryString);
                    }

                    // Scroll to results
                    setTimeout(() => {
                        const resultsDiv = document.querySelector('.mt-12');
                        if (resultsDiv) {
                            resultsDiv.scrollIntoView({ behavior: 'smooth' });
                        }
                    }, 100);

                } catch (error) {
                    if (smart) {
                        this.mergeError = window.APP_TRANSLATIONS.errorGeneratingLinks;
                        return;
                    }
                    console.error('Error generating links:', error);
                    alert(window.APP_TRANSLATIONS.errorGeneratingLinks);
                } finally {
                    this.loading = false;
                }
            },

            async shortenLinks() {
                // Check if links are already shortened
                if (this.shortenedLinks) {
                    alert(window.APP_TRANSLATIONS.alreadyShortened);
                    return;
                }

                if (!this.generatedLinks) {
                    return;
                }

                this.shortening = true;
                try {
                    const origin = window.location.origin;
                    const shortened = {};

                    // Use custom short code if provided, otherwise let backend generate it once
                    let shortCode = this.customShortCode.trim();
                    let isFirstRequest = true;

                    // Shorten each link type
                    for (const [type, url] of Object.entries(this.generatedLinks)) {
                        try {
                            const storedUrl = new URL(url);
                            storedUrl.searchParams.delete('token');
                            const response = await fetch(`${origin}/shorten-v2`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ url: storedUrl.toString(), shortCode: shortCode || undefined })
                            });
                            if (!response.ok) {
                                const error = new Error(`Failed to shorten ${type} link`);
                                error.status = response.status;
                                throw error;
                            }
                            const returnedCode = await response.text();

                            // If this is the first request and no custom code was provided,
                            // use the backend-generated code for all subsequent requests
                            if (isFirstRequest && !shortCode) {
                                shortCode = returnedCode;
                            }
                            isFirstRequest = false;

                            // Map types to their corresponding path prefixes
                            const prefixMap = {
                                android: 'g',
                                xray: 'x',
                                v2rayn: 'n',
                                singbox: 'b',
                                clash: 'c',
                                surge: 's'
                            };

                            shortened[type] = this.withAccessToken(`${origin}/${prefixMap[type]}/${returnedCode}`);
                        } catch (error) {
                            console.error(`Error shortening ${type} link:`, error);
                            throw error;
                        }
                    }

                    this.shortenedLinks = shortened;
                } catch (error) {
                    console.error('Error shortening links:', error);
                    alert(error.status === 409
                        ? window.APP_TRANSLATIONS.shortCodeConflict
                        : window.APP_TRANSLATIONS.shortenFailed);
                } finally {
                    this.shortening = false;
                }
            },

            // Handle input change with debounce
            handleInputChange(val) {
                this.sourceError = '';
                this.resetResults();
                // Clear previous timer
                if (this.parseDebounceTimer) {
                    clearTimeout(this.parseDebounceTimer);
                }

                // If input is empty, don't try to parse
                if (this.mergeMode === 'smart' || !val || !val.trim()) {
                    return;
                }

                // Debounce for 500ms
                this.parseDebounceTimer = setTimeout(() => {
                    this.tryParseSubscriptionUrl(val.trim());
                }, 500);
            },

            // Check if input looks like a subscription URL
            isSubscriptionUrl(text) {
                // Check if it's a single line URL (not multiple lines)
                if (text.includes('\n')) {
                    return false;
                }

                try {
                    const url = new URL(text);
                    if (url.origin !== location.origin) return false;
                    // Check if it matches our short link pattern: /[bcxsn]/[code]
                    const pathMatch = url.pathname.match(/^\/([bcxsng])\/([a-zA-Z0-9_-]+)$/);
                    if (pathMatch) {
                        return true;
                    }

                    // Check if it's a full subscription URL with query params
                    const fullMatch = url.pathname.match(/^\/(singbox|clash|xray|surge|v2rayn|android)$/);
                    if (fullMatch && url.search) {
                        return true;
                    }

                    return false;
                } catch {
                    return false;
                }
            },

            // Try to parse subscription URL
            async tryParseSubscriptionUrl(text) {
                if (!this.isSubscriptionUrl(text)) {
                    return;
                }

                this.parsingUrl = true;
                try {
                    let urlToParse;

                    try {
                        urlToParse = new URL(text);
                    } catch {
                        return;
                    }

                    // Check if it's a short link
                    const shortMatch = urlToParse.pathname.match(/^\/([bcxsng])\/([a-zA-Z0-9_-]+)$/);

                    if (shortMatch) {
                        // It's a short link, resolve it first
                        const source = urlToParse.origin + urlToParse.pathname;
                        const response = await fetch(`/resolve?url=${encodeURIComponent(source)}`);
                        if (!response.ok) {
                            throw new Error(response.status === 404 ? 'missing' : 'invalid');
                        }

                        const data = await response.json();
                        if (!data.originalUrl) {
                            throw new Error('invalid');
                        }

                        urlToParse = new URL(data.originalUrl);
                    }

                    // Now parse the full URL and populate form
                    if (this.mergeMode === 'smart' || this.input.trim() !== text) return;
                    this.populateFormFromUrl(urlToParse);

                    // Show a success message
                    const message = window.APP_TRANSLATIONS?.urlParsedSuccess || '已成功解析订阅链接配置';
                    console.log(message);

                } catch (error) {
                    if (this.input.trim() === text) {
                        this.sourceError = error.message === 'missing'
                            ? window.APP_TRANSLATIONS.shortUrlNotFound
                            : window.APP_TRANSLATIONS.invalidShortUrl;
                    }
                } finally {
                    this.parsingUrl = false;
                }
            },

            // Populate form fields from parsed URL
            populateFormFromUrl(url) {
                const params = new URLSearchParams(url.search);

                // Extract config (the original subscription URLs)
                const config = params.get('config');
                this.mergeMode = params.get('smart_merge') === 'true' ? 'smart' : 'normal';
                if (this.mergeMode === 'smart') {
                    this.smartInput = config || '';
                    this.mainExit = params.get('main_exit') || '';
                    this.aiExit = params.get('ai_exit') || '';
                    this.googleExit = params.get('google_exit') || '';
                    this.relayMode = params.get('relay_mode') === 'manual' ? 'manual' : 'auto';
                    this.input = '';
                } else this.input = config || '';
                this.fixedInput = params.get('fixedNodes') || '';
                this.landingInput = params.get('landingNodes') || '';
                this.includeServerExits = params.get('server_exits') === 'true';
                if (params.has('chainFixedExits')) this.chainEnabled = params.get('chainFixedExits') === 'true';
                else this.chainEnabled = params.get('chain') === 'true';

                // Extract selectedRules
                const selectedRules = params.get('selectedRules');
                if (selectedRules) {
                    try {
                        const parsed = JSON.parse(selectedRules);
                        if (Array.isArray(parsed)) {
                            this.selectedRules = parsed;
                            this.selectedPredefinedRule = 'custom';
                        }
                    } catch (e) {
                        console.warn('Failed to parse selectedRules:', e);
                    }
                }

                // Extract customRules
                const customRules = params.get('customRules');
                if (customRules) {
                    try {
                        const parsed = JSON.parse(customRules);
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            // Dispatch custom event for CustomRules component to listen
                            window.dispatchEvent(new CustomEvent('restore-custom-rules', {
                                detail: { rules: parsed }
                            }));
                        }
                    } catch (e) {
                        console.warn('Failed to parse customRules:', e);
                    }
                }

                // Extract other parameters
                this.groupByCountry = params.get('group_by_country') === 'true';
                this.includeAutoSelect = params.get('include_auto_select') !== 'false';
                this.enableClashUI = params.get('enable_clash_ui') === 'true';

                const externalController = params.get('external_controller');
                if (externalController) {
                    this.externalController = externalController;
                }

                const externalUiDownloadUrl = params.get('external_ui_download_url');
                if (externalUiDownloadUrl) {
                    this.externalUiDownloadUrl = externalUiDownloadUrl;
                }

                const ua = params.get('ua');
                if (ua) {
                    this.customUA = ua;
                }

                const configId = params.get('configId');
                this.currentConfigId = configId || '';
                this.updateConfigIdInUrl(this.currentConfigId);

                // Expand advanced options if any advanced settings are present
                if (selectedRules || customRules || this.groupByCountry || this.enableClashUI ||
                    externalController || externalUiDownloadUrl || ua || configId) {
                    this.showAdvanced = true;
                }
            }
        }
    }
};
