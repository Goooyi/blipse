import { UndescribedTooltip } from "./Tooltip-6G1MHS9d.js";
import { r as isTooltipDescription } from "./index-BFqgaA20.js";
// node_modules/@astryxdesign/core/dist/Text/cutText.js
/** Whether a box clips its content. */
function overflows(element) {
	const box = element.clientWidth || (element instanceof HTMLElement ? element.offsetWidth : 0);
	return box > 0 && element.scrollWidth > box;
}
/** Whether an element is visually hidden: a screen-reader-only label. */
function isVisuallyHidden(element) {
	const style = element.ownerDocument.defaultView?.getComputedStyle(element);
	return style != null && style.position === "absolute" && (style.clip !== "" && style.clip !== "auto" || style.clipPath !== "" && style.clipPath !== "none");
}
var FIELD_SELECTOR = "input, textarea, select, [contenteditable]:not([contenteditable=\"false\"]), [role=\"combobox\"], [role=\"listbox\"], [role=\"searchbox\"], [role=\"spinbutton\"], [role=\"slider\"], [role=\"textbox\"]";
/**
* Whether an element is left out of the measured text: hidden, a hidden copy
* (ToggleButton's bold-width reservation), visually hidden, or a field, whose
* value clips inside its own box and is not the cut text.
*/
function isLeftOut(element) {
	return element.closest(`[hidden], [aria-hidden="true"], ${FIELD_SELECTOR}`) != null || isVisuallyHidden(element);
}
/** Whether text is cut: its box, or a box inside it that a reader sees, clips it. */
function isTextCut(element) {
	return overflows(element) || [...element.querySelectorAll("*")].some((child) => !isLeftOut(child) && overflows(child));
}
/**
* The text a sighted reader sees, without hidden, visually hidden and field
* text: the label or heading itself.
*/
function visibleText(root) {
	let text = "";
	const walk = (node) => {
		if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
		else if (node instanceof Element && !isLeftOut(node)) node.childNodes.forEach(walk);
	};
	walk(root);
	return text.replace(/\s+/g, " ").trim();
}
/**
* Whether a caller's tooltip already describes the anchor (a Button's
* `tooltip` prop or a wrapping Tooltip). Its tooltip replaces this one, so one
* tooltip shows at one spot.
*/
function hasCallerTooltip(anchor) {
	return (anchor.getAttribute("aria-describedby")?.split(/\s+/) ?? []).some((id) => {
		const described = id === "" ? null : anchor.ownerDocument.getElementById(id);
		return described != null && (described.closest("[role=\"tooltip\"]") != null || isTooltipDescription(described));
	});
}
/**
* The text keyboard focus on `target` should show for the anchor: the
* measured element's text (the anchor's own without `measureRef`) when a box
* cuts it short and focus is inside the anchor; otherwise `null`. With
* `yieldsToCallerTooltip` (a Button), a caller tooltip that describes the
* anchor also gives `null`.
*/
function cutTextFor(anchorRef, measureRef, target, yieldsToCallerTooltip) {
	const anchor = anchorRef.current;
	const measured = measureRef?.current ?? anchor;
	if (anchor == null || measured == null || !anchor.contains(target) || yieldsToCallerTooltip && hasCallerTooltip(anchor)) return null;
	const text = visibleText(measured);
	return text !== "" && isTextCut(measured) ? text : null;
}
export { UndescribedTooltip, cutTextFor };
