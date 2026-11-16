package dev.feedbouncer.app

import android.app.Application
import com.google.firebase.Firebase
import com.google.firebase.appcheck.appCheck
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory
import com.google.firebase.initialize
import com.google.firebase.remoteconfig.remoteConfig

class FeedBouncerApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Firebase.initialize(this)
        // Hackathon build: debug provider. The token is printed to logcat on first run
        // ("Enter this debug secret into the allow list…") — register it in the Firebase console.
        Firebase.appCheck.installAppCheckProviderFactory(DebugAppCheckProviderFactory.getInstance())
        Firebase.remoteConfig.setDefaultsAsync(Prompts.remoteDefaults)
        Firebase.remoteConfig.fetchAndActivate()
        RuleRepository.start() // runs for the UI and for the notification listener alike
    }
}
