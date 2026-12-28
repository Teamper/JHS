package io.github.teamper.jhs.database

import android.content.Context
import androidx.room.*
import kotlinx.coroutines.flow.Flow
import androidx.sqlite.driver.bundled.BundledSQLiteDriver

@Entity(tableName = "receipts")
data class ReceiptRow(@PrimaryKey val key: String, val value: String)

@Dao
interface ReceiptStore {
    @Query("SELECT value FROM receipts WHERE [key] = :key")
    suspend fun get(key: String): String?

    @Upsert
    suspend fun put(row: ReceiptRow)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertMissing(rows: List<ReceiptRow>)

    @Query("SELECT * FROM receipts ORDER BY rowid DESC")
    suspend fun list(): List<ReceiptRow>

    @Query("SELECT * FROM receipts ORDER BY rowid DESC")
    fun observe(): Flow<List<ReceiptRow>>
}

@Database(entities = [ReceiptRow::class], version = 1)
abstract class ReceiptDatabase : RoomDatabase() {
    abstract fun receipts(): ReceiptStore

    companion object {
        fun open(context: Context, name: String = "jhs-native-receipts.sqlite"): ReceiptDatabase =
            Room.databaseBuilder(context.applicationContext, ReceiptDatabase::class.java, name)
                .setDriver(BundledSQLiteDriver()).build()
    }
}
