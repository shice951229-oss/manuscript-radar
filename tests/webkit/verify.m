#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <stdio.h>

static WKWebExtensionController *controller;
static WKWebExtensionContext *ctx;
static WKWebView *view;
static NSString *script;
static NSString *snapshotPath;
static NSURL *pageURL;

static void fail(NSError *error) {
    NSLog(@"Error: %@ %@ %@", error.localizedDescription, error.userInfo, ctx.errors);
    exit(1);
}
static void done(void) {
    if (ctx.errors.count) fail(ctx.errors.firstObject);
    if (!snapshotPath) exit(0);
    [view takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
        if (error) fail(error);
        NSData *bytes = [[NSBitmapImageRep imageRepWithData:image.TIFFRepresentation] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (![bytes writeToFile:snapshotPath atomically:YES]) exit(5);
        exit(0);
    }];
}
@interface Checker : NSObject<WKNavigationDelegate>
@end
@implementation Checker
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    // Use a static extension resource before starting the UI. Seed only this
    // non-persistent profile so all of the scenarios can run offline.
    if ([webView.URL.lastPathComponent isEqualToString:@"styles.css"]) {
        NSString *init = @"const api=globalThis.browser ?? globalThis.chrome; await api.storage.local.set({mr_release_status_v1:{tag:'v99.0.1',packages:['Safari','Windows','ego-lite'],attemptedAt:Date.now(),checkedAt:Date.now(),notified:'v99.0.1'}});";
        [view callAsyncJavaScript:init arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id v, NSError *error) {
            if (error) fail(error);
            [view loadRequest:[NSURLRequest requestWithURL:pageURL]];
        }];
        return;
    }
    [view callAsyncJavaScript:script arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id v, NSError *error) {
        if (error) fail(error);
        NSDictionary *result = [NSJSONSerialization JSONObjectWithData:[v dataUsingEncoding:NSUTF8StringEncoding] options:0 error:NULL];
        if (!result || result[@"failure"] || [result[@"errors"] count] || [result[@"widths"] count] || ![result[@"checks"] count]) {
            NSLog(@"Scenario failed: %@", v);
            exit(6);
        }
        printf("WebKit: %lu checks completed, no horizontal overflow or page errors.\n", (unsigned long)[result[@"checks"] count]);
        fflush(stdout);
        done();
    }];
}
- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error { fail(error); }
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error { fail(error); }
@end

static Checker *checker;
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 3) return 2;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSURL *base = [NSURL fileURLWithPath:@(argv[1])].absoluteURL; NSLog(@"Testing %@ (%@)", base.absoluteString, NSBundle.mainBundle.bundleIdentifier);
        NSError *error = nil;
        script = [NSString stringWithContentsOfFile:@(argv[2]) encoding:NSUTF8StringEncoding error:&error];
        if (error) fail(error);
        script=[script stringByAppendingString:@"\nreturn await verifyExtension();"];
        if (argc>3) snapshotPath=@(argv[3]);
        int width=argc>4 ? atoi(argv[4]) : 1280;
        NSString *name=argc>5 ? @(argv[5]) : nil;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(30 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            NSLog(@"Timeout %@", ctx.errors); exit(3);
        });
        [WKWebExtension extensionWithResourceBaseURL:base completionHandler:^(WKWebExtension *ext, NSError *error) {
            if (error) fail(error);
            NSLog(@"%@ %@ | MV%.0f | Background %d persistent %d | Options %d | Permissions %@",
                  ext.displayName,ext.version,ext.manifestVersion,ext.hasBackgroundContent, ext.hasPersistentBackgroundContent,ext.hasOptionsPage,ext.requestedPermissions);
            if (ext.errors.count) fail(ext.errors.firstObject);
            WKWebExtensionControllerConfiguration *config = [WKWebExtensionControllerConfiguration nonPersistentConfiguration];
            config.defaultWebsiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
            controller = [[WKWebExtensionController alloc] initWithConfiguration:config];
            ctx = [WKWebExtensionContext contextForExtension:ext];
            for (NSString *permission in ext.requestedPermissions) {
                if ([@[@"storage", @"alarms"] containsObject:permission]) [ctx setPermissionStatus:WKWebExtensionContextPermissionStatusGrantedExplicitly forPermission:permission];
            }
            NSError *loadError=nil;
            if (![controller loadExtensionContext:ctx error:&loadError]) fail(loadError);
            [ctx loadBackgroundContentWithCompletionHandler:^(NSError *error) {
                if (error) fail(error);
                WKWebViewConfiguration *options=ctx.webViewConfiguration;
                if (!options || !ctx.optionsPageURL) { NSLog(@"No options context"); exit(4); }
                WKUserScript *errors = [[WKUserScript alloc] initWithSource:@"window.errors=[]; window.addEventListener('error',e=>errors.push(String(e.message || e.target?.src)));window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));" injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];
                [options.userContentController addUserScript:errors];
                view=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,width,width==390 ? 550 : 780) configuration:options];
                checker=[Checker new];
                view.navigationDelegate=checker;
                pageURL = name ? [NSURL URLWithString:name relativeToURL:ctx.baseURL].absoluteURL : ctx.optionsPageURL;
                NSURL *fixture = [NSURL URLWithString:@"ui/styles.css" relativeToURL:ctx.baseURL].absoluteURL;
                [view loadRequest:[NSURLRequest requestWithURL:fixture]];
            }];
        }];
        [NSApp run];
    }
    return 0;
}
