package dev.feedbouncer.app

import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.auth
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.firestore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.tasks.await

/** Live copy of the signed-in user's rules + settings (Firestore: users/{uid}/…), shared with the extension. */
object RuleRepository {
    val rules = MutableStateFlow<List<Rule>>(emptyList())
    val enabledSites = MutableStateFlow(setOf("x", "reddit", "youtube"))
    val userEmail = MutableStateFlow<String?>(null)

    private var listeners = emptyList<ListenerRegistration>()

    private fun userDoc() = Firebase.auth.currentUser?.let { Firebase.firestore.collection("users").document(it.uid) }
        ?: error("Sign in first")

    fun start() {
        Firebase.auth.addAuthStateListener { attach(it.currentUser) }
    }

    private fun attach(user: FirebaseUser?) {
        listeners.forEach { it.remove() }
        listeners = emptyList()
        userEmail.value = user?.email
        rules.value = emptyList()
        if (user == null) return
        val doc = Firebase.firestore.collection("users").document(user.uid)
        listeners = listOf(
            doc.collection("rules").addSnapshotListener { snap, _ ->
                if (snap != null) rules.value = snap.documents.mapNotNull { d -> d.data?.let(Rule::fromMap) }.sortedBy { it.id }
            },
            doc.collection("settings").document("main").addSnapshotListener { snap, _ ->
                val sites = (snap?.get("enabledSites") as? List<*>)?.filterIsInstance<String>()
                if (sites != null) enabledSites.value = sites.toSet()
            },
        )
    }

    suspend fun save(rule: Rule) {
        userDoc().collection("rules").document(rule.id).set(rule.toMap()).await()
    }

    suspend fun delete(id: String) {
        userDoc().collection("rules").document(id).delete().await()
    }

    /** Compile in the cloud (rule text only) and store. Used for new rules and recompiles. */
    suspend fun compileAndSave(text: String, existing: Rule? = null) {
        val out = Models.compile(text)
        save(
            Rule(
                id = existing?.id ?: "r" + System.currentTimeMillis().toString(36),
                text = text,
                type = out.type,
                enabled = existing?.enabled ?: true,
                version = (existing?.version ?: 0) + 1,
                compiled = out.rule,
                compiledAt = System.currentTimeMillis(),
                searchEntryPointHtml = out.searchEntryPointHtml,
            ),
        )
    }
}
