import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import jquery from "jquery";
import { JavDbPreviewController as PreviewVideoPlugin } from "../src/features/detail/javdb-preview-controller.js";
import { initializeRuntimeConstants } from "../src/core/constants.js";
let dom, plugin;
function setup({ open = true, playing = true, dmm = true, muted = false } = {}) {
    dom = new JSDOM(`<div class="${open ? "fancybox-content" : "hidden-source"}"><video id="preview-video" src="https://example.test/native.m3u8"></video></div>`, { url: "https://javdb.com/v/test" });
    const $ = jquery(dom.window), settings = { enablePreviewVideo: "yes", enableLoadPreviewVideo: dmm ? "yes" : "no", videoMuted: muted };
    for (const [key,value] of Object.entries({window:dom.window,document:dom.window.document,$,getComputedStyle:dom.window.getComputedStyle.bind(dom.window),MutationObserver:dom.window.MutationObserver,clog:{warn(){},error(){},debug(){}},show:{error:vi.fn()}})) vi.stubGlobal(key,value);
    initializeRuntimeConstants(dom.window.location);
    Object.defineProperty(dom.window.HTMLMediaElement.prototype, "paused", { configurable:true,get(){return this.dataset.playing !== "true";} });
    dom.window.HTMLMediaElement.prototype.play = vi.fn(async function(){ this.dataset.playing = "true"; });
    dom.window.HTMLMediaElement.prototype.pause = vi.fn(function(){this.dataset.playing = "false";});
    dom.window.HTMLMediaElement.prototype.load = vi.fn();
    Object.defineProperty(dom.window.HTMLMediaElement.prototype, "readyState", {configurable:true,get(){return 4;}});
    const native = $("video")[0]; native.dataset.playing = String(playing); native.currentTime = 7;
    plugin = new PreviewVideoPlugin(); plugin.getRuntimeService = () => ({ snapshot:()=>settings, set:async(key,value)=>{settings[key]=value;} }); plugin.getOptionalDependency = ()=>null;
    plugin.getDmmPreview = async()=>({sources:{mhb_w:"https://example.test/dmm.mp4"},error:null});
    return { $,native,settings };
}
afterEach(()=>{plugin?.disposePreviewSession();dom?.window.close();vi.useRealTimers();vi.unstubAllGlobals();});
describe("preview playback contracts", () => {
    it("returns to native after DMM readiness times out without changing pause",async()=>{
        vi.useFakeTimers(); const {native}=setup({playing:false});
        Object.defineProperty(dom.window.HTMLMediaElement.prototype,"readyState",{configurable:true,get(){return 0;}});
        const pending=plugin.handleVideo();
        await vi.advanceTimersByTimeAsync(10001); await pending;
        expect(native.classList.contains("jhs-native-preview-hidden")).toBe(false);
        expect(native.paused).toBe(true);
        expect(document.querySelector("#jhs-preview-video")).toBeNull();
        expect(document.querySelector("#speed-btn")).not.toBeNull();
    });
    it("releases a pending readiness wait when its preview closes",async()=>{
        const {native}=setup({playing:false});
        Object.defineProperty(dom.window.HTMLMediaElement.prototype,"readyState",{configurable:true,get(){return 0;}});
        const pending=plugin.handleVideo(); await Promise.resolve(); await Promise.resolve();
        plugin.disposePreviewSession(); await pending;
        expect(document.querySelector("#video-bottom-toolbar")).toBeNull();
        expect(native.paused).toBe(true);
    });
    it("does not hide a paused native preview before DMM can load",async()=>{
        const {native}=setup({playing:false});
        Object.defineProperty(dom.window.HTMLMediaElement.prototype, "readyState", {configurable:true,get(){return 0;}});
        const pending=plugin.handleVideo(); await Promise.resolve(); await Promise.resolve();
        expect(native.classList.contains("jhs-native-preview-hidden")).toBe(false);
        document.querySelector("#jhs-preview-video").dispatchEvent(new dom.window.Event("error"));
        await pending;
        expect(native.classList.contains("jhs-native-preview-hidden")).toBe(false);
        expect(native.paused).toBe(true);
    });
    it("never starts or mounts controls on an unopened native source",async()=>{
        const {native}=setup({open:false}); await plugin.handleVideo();
        expect(native.play).not.toHaveBeenCalled(); expect(document.querySelector("#video-bottom-toolbar")).toBeNull();
    });
    it("keeps native playback and its HLS source intact while DMM is pending",async()=>{
        const {native}=setup(); let resolve; plugin.getDmmPreview=()=>new Promise(done=>{resolve=done;});
        const pending=plugin.handleVideo();
        expect(native.paused).toBe(false); expect(native.getAttribute("src")).toBe("https://example.test/native.m3u8"); expect(native.load).not.toHaveBeenCalled();
        resolve({sources:null,error:null}); await pending;
        expect(document.querySelector("#speed-btn")).not.toBeNull(); expect(native.paused).toBe(false);
    });
    it("isolates DMM from native HLS and restores time and playback on DMM OFF",async()=>{
        const {native,settings}=setup(); await plugin.handleVideo();
        const dmm=document.querySelector("#jhs-preview-video"); expect(dmm.getAttribute("src")).toContain("dmm.mp4"); expect(native.paused).toBe(true);
        dmm.currentTime=23; settings.enableLoadPreviewVideo="no"; plugin.unmountDmmPlayer();
        expect(native.currentTime).toBe(23); expect(native.paused).toBe(false); expect(native.getAttribute("src")).toContain("native.m3u8");
        expect(document.querySelector("#jhs-preview-video")).toBeNull(); expect(document.querySelector("#speed-btn")).not.toBeNull();
    });
    it("preserves a user-paused preview when enhancing and restoring it",async()=>{
        const {native,settings}=setup({playing:false}); await plugin.handleVideo();
        expect(document.querySelector("#jhs-preview-video").paused).toBe(true);
        settings.enableLoadPreviewVideo="no"; plugin.unmountDmmPlayer(); expect(native.paused).toBe(true); expect(native.play).not.toHaveBeenCalled();
    });
    it("shows DMM before play and retries autoplay with mute before hiding native",async()=>{
        const {native,settings}=setup(); const attempts=[];
        dom.window.HTMLMediaElement.prototype.play=vi.fn(async function(){ attempts.push({muted:this.muted,visible:this.classList.contains("is-active"),nativePaused:native.paused}); if(!this.muted) throw new Error("autoplay denied"); this.dataset.playing="true"; });
        await plugin.handleVideo();
        expect(attempts).toEqual([{muted:false,visible:true,nativePaused:false},{muted:true,visible:true,nativePaused:false}]);
        expect(native.paused).toBe(true); expect(document.querySelector("#jhs-preview-video").muted).toBe(true);
        document.querySelector("#jhs-preview-video").dispatchEvent(new dom.window.Event("volumechange"));
        expect(settings.videoMuted).toBe(false);
    });
    it("uses the metadata-aware seek when falling back to the previous quality", async () => {
        setup();
        plugin.getDmmPreview = async () => ({ sources: { hhb: "https://example.test/high.mp4", mhb: "https://example.test/low.mp4" }, error: null });
        const ready = vi.spyOn(plugin, "waitForDmmReady").mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await plugin.handleVideo();
        const media = document.querySelector("#jhs-preview-video"), seek = vi.spyOn(plugin, "seekVideo");
        const previous = media.src;
        media.currentTime = 18;
        document.querySelector(".jhs-video-quality-btn:not(.active)").click();
        await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(3));
        expect(media.src).toBe(previous);
        expect(seek).toHaveBeenNthCalledWith(2, media, 18);
    });
    it("applies the saved mute preference and persists volume changes",async()=>{
        const {settings}=setup({muted:true});
        await plugin.handleVideo();
        const dmm=document.querySelector("#jhs-preview-video");
        expect(dmm.muted).toBe(true);
        dmm.muted=false;
        dmm.dispatchEvent(new dom.window.Event("volumechange"));
        await Promise.resolve();
        expect(settings.videoMuted).toBe(false);
    });
});

it.each([true, false])("handles failed quality replacement (native=%s) and preserves the applicable controls", async hasNative => {
    const { native } = setup();
    plugin.getDmmPreview = async () => ({ sources: {
        mhb_w: "https://example.test/dmm.mp4", mmb: "https://example.test/dmm-medium.mp4",
    }, error: null });
    const host = native.parentElement;
    if (!hasNative) native.remove();
    const wait = vi.spyOn(plugin, "waitForDmmReady").mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await plugin.handleVideo(hasNative ? null : host);
    const active = host.querySelector(".jhs-video-quality-btn.active"), other = host.querySelector(".jhs-video-quality-btn:not(.active)");
    other.click();
    await vi.waitFor(() => expect(host.querySelector(".jhs-preview-status").textContent).toContain("画质切换失败"));
    if (hasNative) {
        expect(active.disabled).toBe(true);
        expect(active.closest(".jhs-video-quality-list").hidden).toBe(true);
        expect(native.classList.contains("jhs-native-preview-hidden")).toBe(false);
        expect(host.querySelector("#jhs-preview-video")).toBeNull();
    } else {
        expect(active.disabled).toBe(false);
        active.click();
        await vi.waitFor(() => expect(host.querySelector(".jhs-preview-status").hidden).toBe(true));
        expect(wait).toHaveBeenCalledTimes(4);
        expect(active.getAttribute("aria-pressed")).toBe("true");
    }
});
