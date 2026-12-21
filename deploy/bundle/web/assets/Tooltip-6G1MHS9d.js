import { a as require_jsx_runtime, c as __toESM, i as TooltipDescribesContext, n as useTooltip, o as useIsomorphicLayoutEffect, s as require_react, t as focusOutlineProps } from "./index-BFqgaA20.js";
// node_modules/@astryxdesign/core/dist/utils/accessibleName.js
var import_react = /* @__PURE__ */ __toESM(require_react(), 1);
/**
* @file accessibleName.ts
* @input A rendered element
* @output The name an assistive technology reads for it, as far as the DOM
*   gives it: `aria-labelledby` targets, `aria-label`, its own labels, an
*   input button's value, its visible text (`aria-hidden` and `hidden` content
*   left out, an inner image's alt, `aria-label` or svg title counted), then
*   `title`
* @position Internal utility, not exported from the package: DropdownMenu
*   names a menu after a custom trigger and a level after a node label, SideNav finds a re-rendered
*   header or footer control again by name (`component:SideNav` AR3), and
*   Tooltip compares its text with its trigger's name
*/
/** Text an assistive technology reads from `element`: `aria-hidden` and `hidden` content left out. */
function visibleText(element) {
	const copy = element.cloneNode(true);
	for (const hidden of copy.querySelectorAll("[aria-hidden=\"true\"], [hidden]")) hidden.remove();
	for (const named of copy.querySelectorAll("img[alt], [aria-label]")) {
		const name = named.getAttribute(named.tagName === "IMG" ? "alt" : "aria-label") ?? "";
		named.replaceWith(copy.ownerDocument.createTextNode(` ${name} `));
	}
	for (const svg of copy.querySelectorAll("svg")) {
		const title = svg.querySelector("title")?.textContent ?? "";
		svg.replaceWith(copy.ownerDocument.createTextNode(` ${title} `));
	}
	return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}
// node_modules/@astryxdesign/core/dist/Tooltip/Tooltip.js
/**
* @file Tooltip.tsx
* @input Uses React, useTooltip hook
* @output Exports Tooltip component for hover/focus triggered tooltips
* @position Layer component; uses display:contents wrapper to avoid cloneElement
*
* SYNC: When modified, update these files to stay in sync:
* - /packages/core/src/Tooltip/index.ts
* - /apps/storybook/stories/Tooltip.stories.tsx
* - /packages/cli/assets/templates/blocks/components/Tooltip/ (showcase blocks)
*/
var import_jsx_runtime = require_jsx_runtime();
var styles = {
	wrapperInline: {
		k1xSpc: "xt0psk2",
		$$css: true
	},
	hoverIndication: {
		kMnn75: "xujl8zx",
		kmVMDM: "xev0dqp",
		k1TLXF: "xycaml9",
		kcSHmL: "xrys4gj",
		$$css: true
	}
};
/**
* Check if children are text-only (no React elements)
*/
function isTextOnly(children) {
	return typeof children === "string" || typeof children === "number";
}
/** Merges ARIA ID lists, each id once. */
function mergeIds(...ids) {
	const tokens = new Set(ids.flatMap((id) => id == null ? [] : id.split(/\s+/).filter(Boolean)));
	return tokens.size > 0 ? [...tokens].join(" ") : void 0;
}
/**
* The trigger's accessible name as Button's `tooltip` reads it: its
* `aria-label`, else the text an assistive technology reads in it (not this
* tooltip's own hidden copy). Null when `aria-labelledby` names it from
* other elements: that name is not compared, so the tooltip still describes
* the trigger.
*/
function nameOf(element) {
	if (element.hasAttribute("aria-labelledby")) return null;
	const label = element.getAttribute("aria-label");
	if (label != null && label.trim() !== "") return label.trim();
	return visibleText(element);
}
/** A tooltip that repeats its trigger's name adds no description. */
function repeatsName(element, contentText) {
	const text = contentText?.trim() ?? "";
	return text !== "" && text === nameOf(element);
}
/** Sets `aria-describedby`, or removes it when no id is left. */
function setDescribedBy(element, ids) {
	if (ids == null) element.removeAttribute("aria-describedby");
	else element.setAttribute("aria-describedby", ids);
}
/**
* Tooltip component for displaying informative text on hover/focus.
*
* Uses inverted colors (dark background, light text) for high contrast.
* Uses a display:contents wrapper so children refs are preserved.
* Uses CSS anchor positioning and the Popover API for optimal performance.
*
* @example
* ```
* <Tooltip content="Helpful tooltip text" placement="above">
*   <Button>Hover me</Button>
* </Tooltip>
* ```
*/
function Tooltip({ children, anchorRef, content, placement = "above", alignment = "center", delay = 200, hideDelay = 0, focusTrigger = "auto", touchTrigger = "auto", isEnabled = true, onOpenChange, hasHoverIndication = "auto", isOpen, isDefaultOpen, maxWidth }) {
	const wrapperRef = import_react.useRef(null);
	const textOnly = children != null ? isTextOnly(children) : false;
	const contentText = typeof content === "string" || typeof content === "number" ? String(content) : null;
	const showHoverIndication = hasHoverIndication === true || hasHoverIndication === "auto" && textOnly;
	const handleShow = import_react.useCallback(() => {
		onOpenChange?.(true);
	}, [onOpenChange]);
	const handleHide = import_react.useCallback(() => {
		onOpenChange?.(false);
	}, [onOpenChange]);
	const tooltip = useTooltip({
		placement,
		alignment,
		delay,
		hideDelay,
		focusTrigger,
		touchTrigger,
		isEnabled,
		isOpen,
		isDefaultOpen,
		maxWidth,
		onShow: handleShow,
		onHide: handleHide
	});
	useIsomorphicLayoutEffect(() => {
		if (!anchorRef) return;
		const attach = (el) => {
			tooltip.ref(el);
			const existingDescribedBy = el.getAttribute("aria-describedby");
			if (!repeatsName(el, contentText)) setDescribedBy(el, mergeIds(existingDescribedBy, tooltip.describedBy));
			return () => {
				tooltip.ref(null);
				if (existingDescribedBy) el.setAttribute("aria-describedby", existingDescribedBy);
				else el.removeAttribute("aria-describedby");
			};
		};
		const el = anchorRef.current;
		if (el) return attach(el);
		let detach;
		let cancelled = false;
		queueMicrotask(() => {
			if (cancelled) return;
			const el = anchorRef.current;
			if (el) detach = attach(el);
		});
		return () => {
			cancelled = true;
			detach?.();
		};
	}, [
		anchorRef,
		contentText,
		tooltip.ref,
		tooltip.describedBy
	]);
	useIsomorphicLayoutEffect(() => {
		if (anchorRef) return;
		if (textOnly) return;
		const wrapper = wrapperRef.current;
		if (!wrapper) return;
		const firstChild = wrapper.firstElementChild;
		if (!firstChild) return;
		tooltip.ref(firstChild);
		const existingDescribedBy = firstChild.getAttribute("aria-describedby");
		if (!repeatsName(firstChild, contentText)) setDescribedBy(firstChild, mergeIds(existingDescribedBy, tooltip.describedBy));
		return () => {
			tooltip.ref(null);
			if (existingDescribedBy) firstChild.setAttribute("aria-describedby", existingDescribedBy);
			else firstChild.removeAttribute("aria-describedby");
		};
	}, [
		anchorRef,
		contentText,
		textOnly,
		tooltip.ref,
		tooltip.describedBy
	]);
	if (anchorRef && children == null) return /*#__PURE__*/ import_jsx_runtime.jsx(import_jsx_runtime.Fragment, { children: tooltip.renderTooltip(content) });
	if (textOnly) return /*#__PURE__*/ import_jsx_runtime.jsxs(import_jsx_runtime.Fragment, { children: [/*#__PURE__*/ import_jsx_runtime.jsx("span", {
		ref: tooltip.ref,
		tabIndex: 0,
		"aria-describedby": tooltip.describedBy || void 0,
		...focusOutlineProps.focusVisible(styles.wrapperInline, showHoverIndication && styles.hoverIndication),
		children
	}), tooltip.renderTooltip(content)] });
	return /*#__PURE__*/ import_jsx_runtime.jsxs(import_jsx_runtime.Fragment, { children: [/*#__PURE__*/ import_jsx_runtime.jsx("div", {
		ref: wrapperRef,
		className: "xjp7ctv",
		children
	}), tooltip.renderTooltip(content)] });
}
Tooltip.displayName = "Tooltip";
/**
* A tooltip whose content is its anchor's own text (cut Text, a cut Button
* label or table heading), so it adds no description: the anchor gets no
* `aria-describedby`. With `isOpen`, it is open while `isOpen` is true and
* `onHide` closes it (Escape). Without `isOpen`, hover, tap and focus open it,
* as they open a Tooltip. Internal: the truncation tooltip module loads it
* with this module; the Tooltip entry does not export it.
*/
function UndescribedTooltip(props) {
	return /*#__PURE__*/ import_jsx_runtime.jsx(TooltipDescribesContext, {
		value: false,
		children: /*#__PURE__*/ import_jsx_runtime.jsx(UndescribedTooltipLayer, { ...props })
	});
}
function UndescribedTooltipLayer({ anchorRef, content, placement = "above", isOpen, onHide }) {
	const tooltip = useTooltip({
		placement,
		isOpen,
		onHide
	});
	const attach = tooltip.ref;
	useIsomorphicLayoutEffect(() => {
		attach(anchorRef.current);
	});
	useIsomorphicLayoutEffect(() => () => {
		attach(null);
	}, [attach]);
	return tooltip.renderTooltip(content);
}
export { Tooltip, UndescribedTooltip };
