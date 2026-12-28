package io.github.teamper.jhs.discover

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import io.github.teamper.jhs.design.ChannelSelector
import io.github.teamper.jhs.design.HomeFilterButton
import io.github.teamper.jhs.design.JhsSpace

@Composable
fun DiscoverToolbar(selected: Channel, filterCount: Int, onFilter: () -> Unit, onSelect: (Channel) -> Unit) {
    Row(Modifier.fillMaxWidth().testTag("discover-toolbar"), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        ChannelSelector(Channel.entries, selected, Channel::label, onSelect, Modifier.weight(1f))
        HomeFilterButton(filterCount, onFilter, "筛选与排序")
    }
}
