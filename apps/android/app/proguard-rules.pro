# Navigation looks up serializers for the application's typed routes.
-keepclassmembers,allowoptimization @kotlinx.serialization.Serializable class io.github.teamper.jhs.android.*Route {
    public static final ** Companion;
    public static final ** INSTANCE;
    public kotlinx.serialization.KSerializer serializer(...);
}
-keepclassmembers,allowoptimization class io.github.teamper.jhs.android.*Route$Companion {
    public kotlinx.serialization.KSerializer serializer(...);
}

# Room derives the generated implementation names from these database classes.
-keepnames class io.github.teamper.jhs.database.LibraryDatabase
-keepnames class io.github.teamper.jhs.database.ReceiptDatabase
-keep,allowoptimization class io.github.teamper.jhs.database.LibraryDatabase_Impl { public <init>(); }
-keep,allowoptimization class io.github.teamper.jhs.database.ReceiptDatabase_Impl { public <init>(); }

# WorkManager stores the worker's class name across app updates.
-keep,allowoptimization class io.github.teamper.jhs.android.WebDavAutoSyncWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}

# Android calls annotated JavaScript bridge methods by name.
-keepclassmembers,allowoptimization class io.github.teamper.jhs.** {
    @android.webkit.JavascriptInterface <methods>;
}

# OkHttp, Media3 and Coil use their bundled consumer rules where required.
# Jsoup parsers are called directly.
