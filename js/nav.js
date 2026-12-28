// The phone bottom bar. The menu's items sit in a row that is only 34rem wide at most, so a person who may open 9 sections would get
// labels about 29 px wide that run into each other. Only as many items as stay readable (ITEM_MIN px each) stay in the bar; the rest
// move to the top of the "More" sheet, ahead of General, in the same order. From 1024 px the sidebar shows everything.
import { $ } from './dom.js';

export const ITEM_MIN = 64; // px one bar item needs for a label like "Mark attendance" to stay on two lines
const BAR_MAX = 544; // #nav is min(34rem, 100% - 24px) wide
const BAR_FRAME = 16 + 56; // its padding and gap, and the More button

/** How many menu items fit in the bar at this window width (never fewer than 3). */
export const barCount = (width) => Math.max(3, Math.floor((Math.min(BAR_MAX, width - 24) - BAR_FRAME) / ITEM_MIN));

/**
 * Put the first `n` live menu items in the bar and the rest at the top of the sheet. `items` is every menu <li> in reading order.
 * A hidden item (a section this person may not open) stays where it is. Focus is given back to a link that had to move.
 */
export function layoutNav({ menuList, sheetList, sheet, more }, n, items) {
  const focused = document.activeElement; // moving a node in the DOM blurs it
  menuList.append(...items); // every item back, in reading order
  sheetList.prepend(...items.filter((li) => !li.hidden).slice(n));
  if (focused && document.activeElement !== focused) focused.focus();
  sheet.hidden = more.hidden = ![...sheetList.children].some((li) => !li.hidden);
  more.toggleAttribute('data-active', !!sheetList.querySelector('[aria-current]')); // the current page is behind More
}

let items;
let watching = false;
/** Lay the bar out for the window now. Call after sections are shown or hidden and after aria-current changes. */
export function fit() {
  const menuList = $('#nav [data-group="menu"] ul');
  items ??= [...menuList.children];
  if (!watching) {
    watching = true;
    addEventListener('resize', fit);
  }
  layoutNav({ menuList, sheetList: $('#nav-general ul'), sheet: $('#nav-general'), more: $('#nav-more') }, matchMedia('(min-width: 64rem)').matches ? Infinity : barCount(innerWidth), items);
}
