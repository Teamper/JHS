// @ts-check
// ==UserScript==
// @name         JHS
// @namespace    https://sleazyfork.org/zh-CN/scripts/578503-jhs-ya
// @version      7.0.3
// @author       JHS Contributors
// @description  JAV Helper Suite：为 JavDB / JavBus 提供浏览、收藏、筛选、资源检索、数据备份与统计增强。
// @license      MIT
// @icon         https://www.google.com/s2/favicons?sz=64&domain=javdb.com
// @homepageURL  https://github.com/Teamper/JHS
// @supportURL   https://github.com/Teamper/JHS/issues
// @match        https://javdb.com/*
// @match        https://www.javbus.com/*
// @match        *://*.123pan.com/*
// @match        https://www.123684.com/*
// @match        https://www.123865.com/*
// @include      https://javdb*.com/*
// @include      https://*javbus*/*
// @include      https://*javsee*/*
// @include      https://*seejav*/*
// @include      https://javtrailers.com/*
// @include      https://subtitlecat.com/*
// @exclude      https://*javbus*/forum/*
// @exclude      https://*javbus*/*actresses
// @exclude      https://*javsee*/forum/*
// @exclude      https://*javsee*/*actresses
// @exclude      https://*seejav*/forum/*
// @exclude      https://*seejav*/*actresses
// @require      https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js
// @require      https://cdn.jsdelivr.net/npm/tabulator-tables@6.3.1/dist/js/tabulator.min.js
// @require      https://cdn.jsdelivr.net/npm/layui-layer@1.0.9/dist/layer.min.js
// @require      https://cdn.jsdelivr.net/npm/blueimp-md5@2.19.0/js/md5.min.js
// @require      https://cdn.jsdelivr.net/npm/toastify-js@1.12.0/src/toastify.min.js
// @require      https://cdn.jsdelivr.net/npm/localforage@1.10.0/dist/localforage.min.js
// @require      https://cdn.jsdelivr.net/npm/viewerjs@1.11.1/dist/viewer.min.js
// @connect      xunlei.com
// @connect      ja.wikipedia.org
// @connect      cc3001.dmm.co.jp
// @connect      cc3001.dmm.com
// @connect      www.dmm.co.jp
// @connect      www.dmm.com
// @connect      api.dmm.com
// @connect      api.video.dmm.co.jp
// @connect      whatslink.info
// @connect      special.dmm.co.jp
// @connect      adult.contents.fc2.com
// @connect      fc2cmadb.com
// @connect      123av.com
// @connect      115.com
// @connect      webapi.115.com
// @connect      u3c3.com
// @connect      u9a9.com
// @connect      sukebei.nyaa.si
// @connect      javstore.net
// @connect      imagetwist.com
// @connect      missav.live
// @connect      jable.tv
// @connect      jav.rs
// @connect      javtrailers.com
// @connect      javdb.com
// @connect      jdforrepam.com
// @connect      javbus.com
// @connect      www.123pan.com
// @connect      yun.123pan.com
// @connect      supjav.com
// @connect      translate-pa.googleapis.com
// @connect      *
// @grant        GM_info
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_openInTab
// @grant        unsafeWindow
// @run-at       document-idle
// @downloadURL https://github.com/Teamper/JHS/releases/latest/download/JHS.user.js
// @updateURL https://raw.githubusercontent.com/Teamper/JHS/main/JHS.user.js
// ==/UserScript==

import { bootstrapJhs, mountBootstrapError } from "./app/bootstrap.js";

if (document.documentElement.hasAttribute("data-jhs-runtime")) {
    mountBootstrapError(new Error("JHS 已在此页面运行，请选择启用油猴版或扩展版"));
} else {
    document.documentElement.setAttribute("data-jhs-runtime", "userscript");
    void bootstrapJhs().catch(mountBootstrapError);
}
