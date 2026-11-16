package dev.feedbouncer.app

import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.firebase.Firebase
import com.google.firebase.ai.DownloadStatus
import com.google.firebase.ai.OnDeviceModelStatus
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.auth.auth
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import java.text.DateFormat
import java.util.Date

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme { App() } }
    }
}

@Composable
private fun App() {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    Scaffold(
        topBar = {
            TabRow(selectedTabIndex = tab) {
                listOf("Setup", "Rules", "Bounced").forEachIndexed { i, title ->
                    Tab(selected = tab == i, onClick = { tab = i }, text = { Text(title) })
                }
            }
        },
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when (tab) {
                0 -> SetupScreen()
                1 -> RulesScreen()
                else -> BouncedScreen()
            }
        }
    }
}

// ---- Setup: account, notification access, on-device model ----------------------

@OptIn(PublicPreviewAPI::class)
@Composable
private fun SetupScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val email by RuleRepository.userEmail.collectAsStateWithLifecycle()
    var message by remember { mutableStateOf("") }

    Text("🔒 Notifications are checked on this phone. ☁️ Only the rule text you type goes to the cloud.")

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("1 · Account", style = MaterialTheme.typography.titleMedium)
            if (email != null) {
                Text("Signed in as $email. Rules sync with the Chrome extension.")
                OutlinedButton(onClick = { Firebase.auth.signOut() }) { Text("Sign out") }
            } else {
                var inputEmail by rememberSaveable { mutableStateOf("") }
                var password by rememberSaveable { mutableStateOf("") }
                OutlinedTextField(inputEmail, { inputEmail = it }, label = { Text("Email") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(password, { password = it }, label = { Text("Password") }, singleLine = true,
                    visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val ready = inputEmail.isNotBlank() && password.length >= 6
                    Button(enabled = ready, onClick = {
                        scope.launch {
                            message = runCatching { Firebase.auth.signInWithEmailAndPassword(inputEmail.trim(), password).await() }
                                .fold({ "" }, { it.message ?: "Sign-in failed" })
                        }
                    }) { Text("Sign in") }
                    OutlinedButton(enabled = ready, onClick = {
                        scope.launch {
                            message = runCatching { Firebase.auth.createUserWithEmailAndPassword(inputEmail.trim(), password).await() }
                                .fold({ "" }, { it.message ?: "Sign-up failed" })
                        }
                    }) { Text("Create account") }
                }
            }
            if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)
        }
    }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("2 · Notification access", style = MaterialTheme.typography.titleMedium)
            val listeners = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners").orEmpty()
            val granted = ComponentName(context, NotificationBouncerService::class.java).flattenToString() in listeners
            Text(if (granted) "✅ Granted. X, Reddit and YouTube notifications are filtered." else "Needed so FeedBouncer can dismiss notifications that match your rules.")
            Button(onClick = { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }) {
                Text(if (granted) "Open settings" else "Grant access")
            }
        }
    }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("3 · On-device AI", style = MaterialTheme.typography.titleMedium)
            var status by remember { mutableStateOf<OnDeviceModelStatus?>(null) }
            var progress by remember { mutableStateOf("") }
            LaunchedEffect(Unit) { status = Models.deviceStatus() }
            Text(
                when (status) {
                    null -> "Checking…"
                    OnDeviceModelStatus.AVAILABLE -> "✅ Gemini Nano is ready. Mood rules run on this phone."
                    OnDeviceModelStatus.DOWNLOADABLE -> "Gemini Nano can be downloaded."
                    OnDeviceModelStatus.DOWNLOADING -> "Gemini Nano is downloading…"
                    else -> "No on-device model on this phone: keyword-only mode. Spoiler and topic rules still work."
                },
            )
            if (status == OnDeviceModelStatus.DOWNLOADABLE) {
                Button(onClick = {
                    scope.launch {
                        Models.downloadDeviceModel().collect {
                            progress = when (it) {
                                is DownloadStatus.DownloadStarted -> "Download started"
                                is DownloadStatus.DownloadInProgress -> "Downloaded ${it.totalBytesDownloaded / 1_000_000} MB"
                                is DownloadStatus.DownloadCompleted -> "Done"
                                is DownloadStatus.DownloadFailed -> "Download failed"
                                else -> progress
                            }
                        }
                        status = Models.deviceStatus()
                    }
                }) { Text("Download model") }
            }
            if (progress.isNotEmpty()) Text(progress)
        }
    }
}

// ---- Rules: list, add (cloud compile), toggle, delete ---------------------------

@Composable
private fun RulesScreen() {
    val scope = rememberCoroutineScope()
    val email by RuleRepository.userEmail.collectAsStateWithLifecycle()
    val rules by RuleRepository.rules.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }

    if (email == null) {
        Text("Sign in on the Setup tab to see and sync your rules.")
        return
    }

    /** Runs a cloud/Firestore action and surfaces its error text (never notification content). */
    fun run(action: suspend () -> Unit) {
        scope.launch {
            busy = true
            message = runCatching { action() }.fold({ "" }, { it.message ?: "Something went wrong" })
            busy = false
        }
    }

    OutlinedTextField(text, { text = it }, label = { Text("New rule, e.g. hide One Piece spoilers") },
        singleLine = true, modifier = Modifier.fillMaxWidth())
    Button(enabled = !busy && text.isNotBlank(), onClick = {
        val ruleText = text.trim()
        text = ""
        run { RuleRepository.compileAndSave(ruleText) }
    }) { Text(if (busy) "Working…" else "Add rule (compiles in the cloud)") }
    if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)

    LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(rules, key = { it.id }) { rule ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(rule.text, style = MaterialTheme.typography.titleMedium)
                            Text("${rule.type} · v${rule.version}", style = MaterialTheme.typography.labelMedium)
                        }
                        Switch(checked = rule.enabled, onCheckedChange = { on ->
                            run { RuleRepository.save(rule.copy(enabled = on, version = rule.version + 1)) }
                        })
                    }
                    rule.compiled?.let { c ->
                        if (c.summary.isNotEmpty()) Text(c.summary)
                        if (c.keywords.isNotEmpty()) Text("Keywords: ${c.keywords.joinToString(", ")}", style = MaterialTheme.typography.bodySmall)
                    }
                    // Google Search suggestions must be displayed with the grounded result.
                    rule.searchEntryPointHtml?.let { html -> SearchSuggestions(html) }
                    Row {
                        TextButton(enabled = !busy, onClick = { run { RuleRepository.compileAndSave(rule.text, rule) } }) { Text("Recompile") }
                        TextButton(enabled = !busy, onClick = { run { RuleRepository.delete(rule.id) } }) { Text("Delete") }
                    }
                }
            }
        }
    }
}

@Composable
private fun SearchSuggestions(html: String) {
    AndroidView(
        modifier = Modifier.fillMaxWidth().height(56.dp),
        factory = { WebView(it) }, // JavaScript stays off (WebView default); links open in the browser
        update = { it.loadDataWithBaseURL(null, html, "text/html", "utf-8", null) },
    )
}

// ---- Bounced log: what was dismissed and why (never the text) --------------------

@Composable
private fun BouncedScreen() {
    val context = LocalContext.current
    val log by remember { BouncedLog.flow(context) }.collectAsStateWithLifecycle(emptyList())
    val rules by RuleRepository.rules.collectAsStateWithLifecycle()
    if (log.isEmpty()) {
        Text("Nothing bounced yet. Only time, app, rule and reason are kept — never the notification text.")
        return
    }
    val format = remember { DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT) }
    LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(log) { b ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    val app = NotificationBouncerService.WATCHED[b.app] ?: b.app
                    Text("${format.format(Date(b.time))} · $app", style = MaterialTheme.typography.labelMedium)
                    Text(rules.firstOrNull { it.id == b.ruleId }?.text ?: b.ruleId, style = MaterialTheme.typography.titleSmall)
                    Text("🔒 ${b.reason}")
                }
            }
        }
    }
}
