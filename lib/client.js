window.__ModuleLoader__.load({
	id: "@zink-ning-lkr/dsh-chat-width",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let _react = require("react");
		const { useSyncExternalStore, useState, useEffect, useRef } = _react;

		//#region constants
		/** Client-side defaults; also the remote-browser fallback. */
		const DEFAULTS = {
			width: 748,
			bubbleMax: 525
		};
		const NS = "chat-width";
		const STYLE_ID = "dsh-chat-width-style";
		//#endregion

		/** Normalize an unknown wire section onto the client shape. */
		function normalize(value) {
			const out = { ...DEFAULTS };
			if (value !== null && typeof value === "object" && !Array.isArray(value)) {
				if (typeof value.width === "number" && value.width >= 480 && value.width <= 1680) out.width = Math.round(value.width);
				if (typeof value.bubbleMax === "number" && value.bubbleMax >= 320 && value.bubbleMax <= 1200) out.bubbleMax = Math.round(value.bubbleMax);
			}
			return out;
		}

		//#region settings bridge controller
		/**
		 * Minimal SettingsScope controller over the loopback bridge routes (same
		 * pattern as dsh-node-nav). Remote browsers are not loopback:
		 * configuration is unavailable there and defaults apply.
		 */
		class WidthSettingsController {
			constructor(loopback) {
				this.loopback = loopback;
				this.readGeneration = 0;
				this.state = {
					status: loopback ? "loading" : "unavailable",
					value: { ...DEFAULTS },
					revision: void 0,
					writable: false,
					error: null
				};
				this.listeners = new Set();
				this.tail = Promise.resolve();
			}
			getSnapshot() {
				return this.state;
			}
			subscribe(listener) {
				this.listeners.add(listener);
				return () => this.listeners.delete(listener);
			}
			_emit() {
				for (const listener of this.listeners) listener();
			}
			async _read() {
				const response = await fetch("/api/dsh-chat-width/settings/describe", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{}"
				});
				const json = await response.json();
				if (!json.ok) throw new Error(json.message ?? "settings describe failed");
				const view = json.value.namespaces.find((candidate) => candidate.ns === NS);
				if (view === void 0) throw new Error("settings namespace not exposed");
				return view;
			}
			async load() {
				if (!this.loopback) {
					this.state = { ...this.state, status: "unavailable" };
					this._emit();
					return;
				}
				const generation = ++this.readGeneration;
				try {
					const view = await this._read();
					if (generation !== this.readGeneration) return;
					this.state = {
						status: "ready",
						value: normalize(view.value),
						revision: view.revision,
						writable: true,
						error: null
					};
				} catch {
					if (generation !== this.readGeneration) return;
					this.state = {
						status: "unavailable",
						value: { ...DEFAULTS },
						revision: void 0,
						writable: false
					};
				}
				this._emit();
			}
			/** Queue one field write; on failure reload host state. */
			set(field, value) {
				return this._write([{ op: "set", path: [field], value }]);
			}
			/** Queue one field clear (re-inherit schema defaults). */
			unset(field) {
				return this._write([{ op: "unset", path: [field] }]);
			}
			_write(ops) {
				if (!this.loopback) return Promise.resolve();
				this.readGeneration += 1;
				const task = this.tail.then(async () => {
					const expectedRevision = this.state.revision;
					const response = await fetch("/api/dsh-chat-width/settings/mutate", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							ns: NS,
							ops,
							...(expectedRevision === void 0 ? {} : { expectedRevision })
						})
					});
					const json = await response.json();
					if (!json.ok) throw new Error(json.message ?? "settings mutate failed");
					this.state = {
						...this.state,
						value: normalize(json.value.value),
						revision: json.value.revision,
						error: null
					};
					this._emit();
				});
				this.tail = task.catch((error) => {
					this.state = {
						...this.state,
						error: error instanceof Error ? error.message : String(error)
					};
					this._emit();
					this.load();
				});
				// Settled: callers may ignore the outcome; a failed write never
				// surfaces as an unhandled rejection, only via state.error.
				return task.then(() => void 0, () => void 0);
			}
		}
		//#endregion

		//#region width applier
		/** One injected rule: user bubble stack follows a CSS variable. */
		const BUBBLE_RULE = `[data-time-hover-root] > :first-child { max-width: min(var(--dsh-user-bubble-max, 525px), 82%); }`;

		/** Cache of the last resolved official selector; refilled on miss. */
		let cachedRootSelector = null;

		/**
		 * Locate the chat column root element — the element that declares
		 * --dsh-chat-content-width — AND its stylesheet selector. Class names are
		 * build-hashed, so scan the stylesheets for the rule that declares the
		 * variable (the variable name is stable) and resolve its selector.
		 * The stylesheet scan re-runs only when the cached selector stops
		 * resolving (DOM/theme swap): steady-state applies cost a single
		 * querySelector instead of walking every stylesheet.
		 * @returns {selector, el} or null.
		 */
		function chatRootOf() {
			if (cachedRootSelector !== null) {
				try {
					const el = document.querySelector(cachedRootSelector);
					if (el !== null) return { selector: cachedRootSelector, el };
				} catch {
					// fall through to a full rescan
				}
			}
			for (const sheet of document.styleSheets) {
				let rules;
				try {
					rules = sheet.cssRules;
				} catch {
					continue;
				}
				for (const rule of rules) {
					if (rule.style && rule.style.getPropertyValue("--dsh-chat-content-width") !== "") {
						const selector = String(rule.selectorText ?? "").split(",")[0].trim();
						if (selector === "") continue;
						try {
							const el = document.querySelector(selector);
							if (el !== null) {
								cachedRootSelector = selector;
								return { selector, el };
							}
						} catch {
							// skip unqueryable selectors (pseudo-elements, :has, ...)
						}
					}
				}
			}
			cachedRootSelector = null;
			return null;
		}

		/** The injected rule element that re-declares the chat width variable. */
		let widthRuleStyle = null;
		/** Identity of the last injected width rule; skips identical rewrites. */
		let lastWidthRule = null;

		/**
		 * Write the width override as a stylesheet rule (same selector as the
		 * official rule, injected later in the head, so it wins the cascade for
		 * EVERY element matching that selector — including elements rendered
		 * after this call). This is what makes the width survive conversation
		 * switches: newly mounted chat roots match the rule automatically.
		 * A no-op when selector + width are unchanged, so steady-state applies
		 * never touch the DOM.
		 * @param selector - official root selector; empty string selects fallback.
		 * @param widthPx - content width in px.
		 */
		function setWidthRule(selector, widthPx) {
			const identity = selector + "\u0000" + widthPx;
			if (identity === lastWidthRule) return;
			lastWidthRule = identity;
			if (widthRuleStyle === null) {
				widthRuleStyle = document.createElement("style");
				widthRuleStyle.setAttribute("data-dsh-chat-width-rule", "");
				document.head.appendChild(widthRuleStyle);
			}
			widthRuleStyle.textContent = selector === ""
				? `[data-chat-flow=""] { max-width: ${widthPx}px !important; }`
				: `${selector} { --dsh-chat-content-width: ${widthPx}px; }`;
		}

		/** User-bubble max-width variable, set once per real change. */
		const BUBBLE_VAR = "--dsh-user-bubble-max";
		function setBubbleVar(bubbleMax) {
			const next = `${bubbleMax}px`;
			if (document.documentElement.style.getPropertyValue(BUBBLE_VAR) === next) return;
			document.documentElement.style.setProperty(BUBBLE_VAR, next);
		}

		/**
		 * Apply the current config to the DOM.
		 * Primary path: inject a stylesheet rule re-declaring the variable on
		 * the chat root (composer derives its max-width from it, so everything
		 * moves together). Fallback when the root cannot be located: cap the
		 * flow column directly via !important.
		 * @param config - normalized config.
		 */
		function applyConfig(config) {
			const hit = chatRootOf();
			// Fallback carries its own identity (empty selector), so the
			// transition between the two paths is always detected.
			setWidthRule(hit === null ? "" : hit.selector, config.width);
			setBubbleVar(config.bubbleMax);
		}

		function ensureStyles() {
			if (document.getElementById(STYLE_ID) !== null) return;
			const style = document.createElement("style");
			style.id = STYLE_ID;
			style.textContent = BUBBLE_RULE;
			document.head.appendChild(style);
		}
		//#endregion

		//#region settings tab
		const FIELD = {
			padding: "12px 0",
			borderTop: "1px solid var(--dsw-alias-border-l2)",
			display: "flex",
			flexDirection: "column",
			gap: "6px"
		};
		const LABEL = {
			color: "var(--dsw-alias-label-primary)",
			fontSize: "13px",
			fontWeight: 500,
			lineHeight: 1.5
		};
		const HINT = {
			color: "var(--dsw-alias-label-tertiary)",
			fontSize: "12px",
			lineHeight: 1.5,
			margin: 0
		};
		const ERROR_HINT = {
			color: "var(--dsw-alias-text-danger, #e5484d)",
			fontSize: "12px",
			lineHeight: 1.5,
			margin: 0
		};
		const SLIDER_ROW = {
			display: "flex",
			alignItems: "center",
			gap: "12px"
		};
		const SLIDER = {
			flex: 1,
			accentColor: "var(--dsw-alias-text-accent, #4c9aff)"
		};
		const VALUE_BADGE = {
			fontFamily: "var(--ds-font-family-code, monospace)",
			fontSize: "12px",
			color: "var(--dsw-alias-label-secondary)",
			background: "var(--dsw-alias-bg-module-platform)",
			borderRadius: "999px",
			padding: "1px 8px",
			whiteSpace: "nowrap",
			minWidth: "58px",
			textAlign: "center"
		};
		const RESET = {
			font: "inherit",
			color: "var(--dsw-alias-label-secondary)",
			cursor: "pointer",
			background: "0 0",
			border: "none",
			padding: "0",
			fontSize: "12px",
			lineHeight: 1.5
		};
		const RESET_ROW = {
			display: "flex",
			justifyContent: "space-between",
			alignItems: "center"
		};

		/** A slider field with debounced commit. */
		function WidthSlider({ label, hint, min, max, step, value, disabled, onChange, badge, fallback }) {
			const [draft, setDraft] = useState(value);
			const timer = useRef(null);
			useEffect(() => {
				setDraft(value);
			}, [value]);
			const commit = (next) => {
				if (timer.current !== null) clearTimeout(timer.current);
				timer.current = setTimeout(() => onChange(next), 300);
			};
			useEffect(() => () => {
				if (timer.current !== null) clearTimeout(timer.current);
			}, []);
			return _react.createElement("div", { style: FIELD },
				_react.createElement("div", { style: RESET_ROW },
					_react.createElement("span", { style: LABEL }, label),
					_react.createElement("button", {
						type: "button",
						style: RESET,
						disabled: disabled,
						onClick: () => {
							if (timer.current !== null) clearTimeout(timer.current);
							// Snap the draft back immediately; the round-trip through
							// unset → reload lands on the same value.
							setDraft(fallback);
							onChange(null);
						}
					}, "恢复默认")
				),
				_react.createElement("div", { style: SLIDER_ROW },
					_react.createElement("input", {
						type: "range",
						min,
						max,
						step,
						value: draft,
						disabled: disabled,
						style: SLIDER,
						onInput: (event) => {
							const next = Number(event.target.value);
							setDraft(next);
							commit(next);
						}
					}),
					_react.createElement("span", { style: VALUE_BADGE }, badge(draft))
				),
				_react.createElement("p", { style: HINT }, hint)
			);
		}

		/**
		 * Configuration card for the settings → 插件 → 对话区宽度 tab.
		 * Sliders preview locally and commit (debounced) through the bridge.
		 */
		function ChatWidthSettingsCard() {
			const snapshot = useSyncExternalStore(
				(listener) => controller.subscribe(listener),
				() => controller.getSnapshot()
			);
			const ready = snapshot.status === "ready";
			const value = snapshot.value;
			const commit = (field, next) => {
				if (next === null) controller.unset(field);
				else controller.set(field, next);
			};
			const rows = [];
			if (snapshot.status === "loading") {
				rows.push(_react.createElement("p", { style: HINT, key: "loading" }, "配置加载中…"));
			} else if (!ready) {
				rows.push(_react.createElement("p", { style: HINT, key: "unavailable" },
					"配置不可用：仅本机 GUI 可配置（远程浏览器使用默认值）。"));
			}
			if (snapshot.error !== null) {
				rows.push(_react.createElement("p", { style: ERROR_HINT, key: "write-error" },
					"保存失败：" + snapshot.error));
			}
			rows.push(_react.createElement(WidthSlider, {
				key: "width",
				label: "对话区内容宽度",
				hint: "消息列与输入框整体宽度；默认 748px（官方原值）。",
				min: 480,
				max: 1680,
				step: 4,
				value: value.width,
				disabled: !ready,
				badge: (v) => `${v}px`,
				fallback: 748,
				onChange: (next) => commit("width", next)
			}));
			rows.push(_react.createElement(WidthSlider, {
				key: "bubbleMax",
				label: "用户气泡最大宽度",
				hint: "气泡上限（不超过容器 82%）；默认 525px（官方原值）。",
				min: 320,
				max: 1200,
				step: 4,
				value: value.bubbleMax,
				disabled: !ready,
				badge: (v) => `${v}px`,
				fallback: 525,
				onChange: (next) => commit("bubbleMax", next)
			}));
			return _react.createElement("div", null, rows);
		}

		let controller = null;
		//#endregion

		//#region apply
		/**
		 * Required services: slots (settings tab) and connection (loopback probe).
		 */
		const inject = ["slots", "connection"];

		/**
		 * Mount the width applier and the settings tab.
		 * @param ctx - client root context.
		 */
		function apply(ctx) {
			const connection = ctx.get("connection");
			// Remote browsers (remote-web-ui) are not loopback connections:
			// configuration is unavailable there and defaults apply. An absent
			// connection service can only mean the local GUI, so assume local.
			const loopback = connection === void 0 || connection.isLoopback !== false;
			controller = new WidthSettingsController(loopback);

			ctx.effect(() => {
				ensureStyles();
				const apply = () => applyConfig(controller.getSnapshot().value);
				const unsubscribe = controller.subscribe(apply);
				// Re-apply whenever a chat flow appears or disappears (session
				// open/close/switch rebuilds the chat root). The injected rule
				// itself already covers newly rendered roots, so this is only a
				// safety net for re-scanning the official selector.
				let hasFlow = false;
				let scheduled = false;
				const schedule = () => {
					if (scheduled) return;
					scheduled = true;
					requestAnimationFrame(() => {
						scheduled = false;
						apply();
					});
				};
				const observer = new MutationObserver(() => {
					const now = document.querySelector('[data-chat-flow=""]') !== null;
					if (now !== hasFlow) {
						hasFlow = now;
						schedule();
					}
				});
				observer.observe(document.body, { childList: true, subtree: true });
				hasFlow = document.querySelector('[data-chat-flow=""]') !== null;
				apply();
				controller.load();
				return () => {
					observer.disconnect();
					unsubscribe();
				};
			}, "dsh-chat-width: width applier");

			ctx.effect(() => {
				ctx.slots.inject("settings.plugins.tab", () => ctx.slots.register({
					name: "settings.plugins.tab",
					id: "dsh-chat-width",
					order: 110,
					label: "对话区宽度"
				}, ChatWidthSettingsCard));
			}, "dsh-chat-width: settings tab");
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
