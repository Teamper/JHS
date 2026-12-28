package io.github.teamper.jhs.android

import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavHostController
import io.github.teamper.jhs.discover.ShareDestination
import io.github.teamper.jhs.discover.SharedTextSheet

// Settings (including nested forms) and login keep the foreground until the user leaves them.
private fun NavBackStackEntry.acceptsShare() = with(destination) {
    hasRoute<DiscoverRoute>() || hasRoute<LibraryRoute>() || hasRoute<CollectionRoute>() ||
        hasRoute<SearchRoute>() || hasRoute<ExactSearchRoute>() || hasRoute<WorkDetailRoute>() ||
        hasRoute<ActorDetailRoute>() || hasRoute<ListWorksRoute>() || hasRoute<FollowRoute>() ||
        hasRoute<FollowedActorsRoute>()
}

@Composable
internal fun SharedTextHost(coordinator: AppCoordinator, nav: NavHostController, entry: NavBackStackEntry?) {
    val draft by coordinator.shares.state.collectAsStateWithLifecycle()
    val target by coordinator.shareDestination.collectAsStateWithLifecycle()
    if (draft == null && target == null) return
    val login by coordinator.loginSite.collectAsStateWithLifecycle()
    val owner = LocalLifecycleOwner.current
    val lifecycle by owner.lifecycle.currentStateAsState()
    if (login != null || lifecycle != Lifecycle.State.RESUMED) return
    if (!coordinator.shareOnly) {
        if (entry == null || !entry.acceptsShare()) return
        val page by entry.lifecycle.currentStateAsState()
        if (page != Lifecycle.State.RESUMED) return
    }

    val activity = LocalActivity.current
    fun active() = owner.lifecycle.currentState == Lifecycle.State.RESUMED && coordinator.loginSite.value == null &&
        (coordinator.shareOnly || nav.currentBackStackEntry === entry && entry?.lifecycle?.currentState == Lifecycle.State.RESUMED)
    draft?.let { shown ->
        SharedTextSheet(shown) { event ->
            if (active()) {
                coordinator.shares.onEvent(shown, event)
                if (coordinator.shareOnly && coordinator.shares.state.value == null) activity?.finish()
            }
        }
    }
    target?.let { destination ->
        LaunchedEffect(destination, entry) {
            if (!active() || !coordinator.consumeShare(destination)) return@LaunchedEffect
            when (destination) {
                is ShareDestination.Search -> nav.openExactSearch(destination.number)
                is ShareDestination.Detail -> nav.navigate(WorkDetailRoute(destination.work))
            }
        }
    }
}
